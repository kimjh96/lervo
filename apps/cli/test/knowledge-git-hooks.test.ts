// Lervo's Git hooks (ADR-0687, delivery, "Lervo Git hooks"; owner rule
// `rule_9e8793dd03de606e27251917`): installed only where nothing of the user's is, run under a real
// `git commit` against a stand-in `lervo`, and failing open with a marker.
import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  readSkippedKnowledgeGitHooks,
  skippedGitHookAttentionItems,
} from "../src/knowledge-git-hook-attention.js";
import { installKnowledgeGitHooks } from "../src/upgrade-knowledge-git-hooks.js";
import { claimPushedHeads } from "../src/work-pushed-marker.js";
import {
  applyKnowledgeGitHooks,
  inspectKnowledgeGitHooks,
  knowledgeGitHookScript,
  KNOWLEDGE_GIT_HOOK_MARKER,
} from "../src/knowledge-git-hooks.js";

const execute = promisify(execFile);
const roots: string[] = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

async function temporary(prefix: string): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function checkout(): Promise<string> {
  const root = await temporary("lervo-git-hooks-");
  await execute("git", ["-C", root, "init", "-q", "-b", "main"]);
  return root;
}

const USER_HOOK = "#!/bin/sh\n# the owner's own check\nexit 0\n";

describe("installing Lervo's Git hooks", () => {
  it("installs both hooks where none is, then finds them current", async () => {
    const root = await checkout();
    const written = await applyKnowledgeGitHooks(await inspectKnowledgeGitHooks(root));
    expect(written.map((path) => path.split("/").at(-1))).toEqual(["pre-commit", "pre-push"]);
    for (const path of written) {
      expect(await readFile(path, "utf8")).toContain(KNOWLEDGE_GIT_HOOK_MARKER);
      expect((await lstat(path)).mode & 0o777).toBe(0o755);
    }
    const again = await inspectKnowledgeGitHooks(root);
    expect(again.state === "hooks" && again.targets.map((target) => target.action)).toEqual([
      "unchanged",
      "unchanged",
    ]);
    expect(await applyKnowledgeGitHooks(again)).toEqual([]);
  });

  it("replaces only its own earlier hook", async () => {
    const root = await checkout();
    const path = resolve(root, ".git/hooks/pre-commit");
    await writeFile(path, `#!/bin/sh\n${KNOWLEDGE_GIT_HOOK_MARKER} v0 (pre-commit).\nexit 0\n`);
    const inspection = await inspectKnowledgeGitHooks(root);
    expect(inspection.state === "hooks" && inspection.targets[0]!.action).toBe("update");
    await applyKnowledgeGitHooks(inspection);
    expect(await readFile(path, "utf8")).toBe(knowledgeGitHookScript("pre-commit"));
  });

  it("leaves a hook of the user's byte for byte and names it in attention", async () => {
    const root = await checkout();
    const path = resolve(root, ".git/hooks/pre-commit");
    await writeFile(path, USER_HOOK, { mode: 0o755 });
    const inspection = await inspectKnowledgeGitHooks(root);
    expect(
      inspection.state === "hooks" && inspection.targets.map((target) => target.action),
    ).toEqual(["skipped_user_owned", "create"]);
    expect(await applyKnowledgeGitHooks(inspection)).toEqual([
      resolve(root, ".git/hooks/pre-push"),
    ]);
    expect(await readFile(path, "utf8")).toBe(USER_HOOK);
    const items = skippedGitHookAttentionItems(await readSkippedKnowledgeGitHooks(root));
    expect(items).toMatchObject([
      {
        kind: "git_hook_skipped_user_owned",
        hook: "pre-commit",
        reason: "user_owned_hook",
        requiresUserAction: false,
        blocking: false,
      },
    ]);
    expect(items[0]!.path.endsWith(".git/hooks/pre-commit")).toBe(true);
    expect(items[0]!.instruction).toContain(
      "A person's commit in this repository stays unrecorded",
    );
  });

  it("installs nothing where core.hooksPath names a directory Lervo does not own", async () => {
    const root = await checkout();
    await mkdir(resolve(root, ".husky"));
    await execute("git", ["-C", root, "config", "core.hooksPath", ".husky"]);
    const inspection = await inspectKnowledgeGitHooks(root);
    expect(inspection.state).toBe("foreign_hooks_path");
    expect(await applyKnowledgeGitHooks(inspection)).toEqual([]);
    await expect(lstat(resolve(root, ".husky/pre-commit"))).rejects.toThrow();
    await expect(lstat(resolve(root, ".git/hooks/pre-commit"))).rejects.toThrow();
    expect(
      skippedGitHookAttentionItems(await readSkippedKnowledgeGitHooks(root)).map((item) => [
        item.hook,
        item.reason,
      ]),
    ).toEqual([
      ["pre-commit", "foreign_hooks_path"],
      ["pre-push", "foreign_hooks_path"],
    ]);
  });
});

describe("the lervo upgrade step", () => {
  it("installs the hooks and reports each with its undo, then has nothing to report", async () => {
    const root = await checkout();
    const receipt = { appliedStages: [] as string[], skippedStages: [], notices: [] };
    await installKnowledgeGitHooks(root, receipt);
    expect(receipt.appliedStages).toEqual(["knowledge_git_hooks"]);
    expect(receipt.notices).toMatchObject([
      {
        stage: "terminal_integration",
        undo: expect.stringMatching(/^rm ".*pre-commit" ".*pre-push"$/u),
      },
    ]);
    const again = { appliedStages: [] as string[], skippedStages: [], notices: [] };
    await installKnowledgeGitHooks(root, again);
    expect(again).toEqual({ appliedStages: [], skippedStages: [], notices: [] });
  });
});

describe("Lervo's pre-commit hook under a real commit", () => {
  /** A checkout with Lervo's hooks and a stand-in `lervo` that runs `body`, or none at all. */
  async function committing(body: string | null) {
    const root = await checkout();
    await applyKnowledgeGitHooks(await inspectKnowledgeGitHooks(root));
    const bin = await temporary("lervo-git-hooks-bin-");
    if (body !== null) {
      await writeFile(resolve(bin, "lervo"), `#!/bin/sh\n${body}\n`);
      await chmod(resolve(bin, "lervo"), 0o755);
    }
    const git = (await execute("sh", ["-c", "command -v git"])).stdout.trim();
    const PATH = [bin, dirname(git), "/usr/bin", "/bin"].join(":");
    const commit = async (session: Record<string, string> = {}) => {
      await writeFile(resolve(root, "file.txt"), `${Math.random()}\n`);
      await execute("git", ["-C", root, "add", "file.txt"], { env: { PATH } });
      const started = performance.now();
      const result = await execute(
        "git",
        ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", "commit", "-qm", "x"],
        { env: { PATH, HOME: root, ...session } },
      ).then(
        ({ stderr }) => ({ committed: true, stderr }),
        (error: { stderr: string }) => ({ committed: false, stderr: error.stderr }),
      );
      return { ...result, seconds: (performance.now() - started) / 1000 };
    };
    const marker = () =>
      readFile(resolve(root, ".git/lervo/failed-open"), "utf8").catch(() => null);
    const claims = () => readdir(resolve(root, ".git/lervo/checks")).catch(() => null);
    return { root, commit, marker, claims };
  }

  /**
   * A stand-in gate that waits `seconds`, then takes its claim with `decision` as Lervo's gate
   * does, keeps what the claim said in `settled` at the checkout's root, prints `notice` if given,
   * and goes on recording for `after` seconds, printing `lateNotice` if given, before it exits with
   * the decision's status.
   */
  const claimingGate = (
    seconds: number,
    decision: "allowed" | "held",
    after = 0,
    notice = "",
    lateNotice = "",
  ) =>
    [
      'while [ "$#" -gt 0 ]; do [ "$1" = --claim ] && claim=$2; shift; done',
      `sleep ${seconds}`,
      "top=$(git rev-parse --show-toplevel)",
      decision === "held" ? "echo 'Held: owner rules changed' >&2" : ":",
      `if ln -s ${decision} "$claim" 2>/dev/null; then echo gate >"$top/settled"; else rm -f "$claim"; echo hook >"$top/settled"; fi`,
      notice === "" ? ":" : `echo '${notice}' >&2`,
      `sleep ${after}`,
      lateNotice === "" ? ":" : `echo '${lateNotice}' >&2`,
      `exit ${decision === "held" ? 3 : 0}`,
    ].join("\n");

  it("lets the commit run when the gate allows it", async () => {
    const { commit, marker } = await committing("exit 0");
    expect((await commit()).committed).toBe(true);
    expect(await marker()).toBeNull();
  });

  it("says nothing about the watchdog it stops after a gate that finished in time", async () => {
    const { commit } = await committing("exit 0");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await commit();
      expect(result.committed).toBe(true);
      // A shell that reaps the killed watchdog itself reports it as `Terminated: 15`, which reads
      // as a gate the watchdog stopped.
      expect(result.stderr).not.toMatch(/Terminated/u);
    }
  });

  it("shows what a gate that let the commit run said, such as the documents it makes suspect", async () => {
    // ADR-0716: the gate prints the documents a commit makes suspect on its stderr and exits 0.
    const notice = "Lervo: README.md:3 may be stale (links apps/cli/src/x.ts, changed).";
    const { commit, marker } = await committing(`echo '${notice}' >&2; exit 0`);
    const result = await commit();
    expect(result.committed).toBe(true);
    expect(result.stderr).toContain(notice);
    expect(await marker()).toBeNull();
  });

  it("refuses the commit when the gate holds it, with the gate's reason", async () => {
    const { commit, marker } = await committing("echo 'Held: owner rules changed' >&2; exit 3");
    const result = await commit();
    expect(result.committed).toBe(false);
    expect(result.stderr).toContain("Held: owner rules changed");
    expect(await marker()).toBeNull();
  });

  it("lets a person's commit run, saying so with a code and marking the cause, when lervo fails, is missing, or takes longer than two seconds", async () => {
    const TIME = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z`;
    const CHECK_ID = String.raw`lervo-gate\.[A-Za-z0-9]{10}`;
    // No check looked for suspect documents when no gate answered; a late one still does.
    const answered =
      "No AI session runs this commit, .* the commit goes on\\. Lervo did not look for documents.*" +
      "Its regular check does, once the commit is on the main checkout's branch\\.";
    for (const [body, line, code, told] of [
      ["exit 2", `gate_failed ${CHECK_ID}`, "knowledge_gate_failed", answered],
      [null, "lervo_missing", "knowledge_gate_lervo_missing", answered],
      ["sleep 6", `deadline ${CHECK_ID}`, "knowledge_gate_deadline", "commit goes on unchecked"],
    ] as const) {
      const { commit, marker } = await committing(body);
      const result = await commit();
      expect(result.committed, String(body)).toBe(true);
      expect(result.seconds).toBeLessThan(5);
      // A gate the watchdog gave up on shows only in the marker, never as the shell's job report.
      const said = result.stderr.trimEnd().split("\n");
      expect(said, String(body)).toHaveLength(1);
      expect(said[0]).toMatch(new RegExp(`^${code}: .*${told}`, "u"));
      // The one who removed Lervo learns which file to delete.
      expect(said[0]!.includes(".git/hooks/pre-commit")).toBe(body === null);
      expect(await marker()).toMatch(new RegExp(`^commit git_hook ${TIME} ${line}\n$`, "u"));
    }
  }, 30_000);

  it("refuses an AI session's commit with a code when lervo is missing or its gate fails, and marks the cause", async () => {
    for (const [body, session, code, cause] of [
      [null, { CLAUDE_CODE_SESSION_ID: "s" }, "knowledge_gate_lervo_missing", "lervo_missing"],
      ["exit 2", { CODEX_THREAD_ID: "t" }, "knowledge_gate_failed", "gate_failed"],
      ["kill -ABRT $$", { LERVO_AGENT_ID: "agt_1" }, "knowledge_gate_failed", "gate_failed"],
    ] as const) {
      const { root, commit, marker } = await committing(body);
      const result = await commit(session);
      expect(result.committed, String(body)).toBe(false);
      expect(result.stderr, String(body)).toMatch(new RegExp(`^${code}: Lervo could not`, "mu"));
      expect(result.stderr).toContain("The commit is refused");
      // The one who removed Lervo learns which file to delete.
      expect(result.stderr.includes(".git/hooks/pre-commit"), root).toBe(body === null);
      expect(await marker()).toMatch(new RegExp(` ${cause}( lervo-gate\\.\\S+)?\n$`, "u"));
    }
  });

  it("refuses an AI session's commit when the check has nowhere to write", async () => {
    const { root, commit, marker } = await committing("exit 0");
    const session = { CLAUDE_CODE_SESSION_ID: "s" };
    // The output file cannot be made.
    const unwritable = await commit({ ...session, TMPDIR: resolve(root, "missing") });
    expect(unwritable.committed).toBe(false);
    expect(unwritable.stderr).toMatch(/^knowledge_gate_failed: /mu);
    // The claims' directory cannot be made.
    await rm(resolve(root, ".git/lervo/checks"), { recursive: true, force: true });
    await writeFile(resolve(root, ".git/lervo/checks"), "a file");
    const unclaimable = await commit(session);
    expect(unclaimable.committed).toBe(false);
    expect(unclaimable.stderr).toMatch(/^knowledge_gate_failed: /mu);
    expect((await marker())!.match(/ gate_failed/gu)).toHaveLength(2);
  });

  it("tells an AI session with a code that its commit runs unchecked past the deadline", async () => {
    const { root, commit, marker } = await committing(claimingGate(3, "held"));
    const result = await commit({ CLAUDE_CODE_SESSION_ID: "s" });
    expect(result.committed).toBe(true);
    expect(result.stderr).toMatch(
      /^knowledge_gate_deadline: .* within 2 seconds, so the commit goes on unchecked\./u,
    );
    expect(result.stderr.trimEnd().split("\n")).toHaveLength(1);
    expect(await marker()).toMatch(/ deadline lervo-gate\.\S+\n$/u);
    // The check it names does go on to its end.
    await new Promise((settle) => setTimeout(settle, 2_000));
    expect(await readFile(resolve(root, "settled"), "utf8")).toBe("hook\n");
  }, 15_000);

  it("shows what a gate that answered said: notices after an allowed claim, a failure, a crash", async () => {
    // ADR-0716: the gate takes its claim, then prints the documents a commit makes suspect.
    const notice = "Lervo: README.md:3 may be stale (links apps/cli/src/x.ts, changed).";
    const allowed = await committing(claimingGate(0, "allowed", 0, notice));
    const result = await allowed.commit();
    expect(result.committed).toBe(true);
    expect(result.stderr).toContain(notice);
    expect(await allowed.marker()).toBeNull();
    // A gate that fails, aborts, or is killed on its own took no claim, yet it answered; a Node
    // abort (134) and the out-of-memory killer (137) end above 128 like a stop, and still show.
    for (const body of ["exit 2", "kill -ABRT $$", "kill -KILL $$"]) {
      const failed = await committing(`echo 'Lervo crashed: ${body}' >&2; ${body}`);
      const failure = await failed.commit();
      expect(failure.committed, body).toBe(true);
      expect(failure.stderr, body).toContain(`Lervo crashed: ${body}`);
      expect(await failed.marker(), body).toMatch(/ gate_failed lervo-gate\.\S+\n$/u);
    }
  });

  it("drops what a gate it gave up on had written, which shows only as the marker line", async () => {
    const { commit, marker } = await committing(
      `echo 'Lervo: half of a notice' >&2\n${claimingGate(3, "allowed")}`,
    );
    const result = await commit();
    expect(result.committed).toBe(true);
    expect(result.stderr).not.toContain("half of a notice");
    expect(await marker()).toMatch(/ deadline lervo-gate\.\S+\n$/u);
  }, 15_000);

  it("removes the claim of a gate that decided in time and writes no marker", async () => {
    const { root, commit, marker, claims } = await committing(claimingGate(0, "allowed"));
    expect((await commit()).committed).toBe(true);
    expect(await readFile(resolve(root, "settled"), "utf8")).toBe("gate\n");
    expect(await claims()).toEqual([]);
    expect(await marker()).toBeNull();
  });

  it("lets a gate the watchdog gave up on run to its end, which finds the claim lost", async () => {
    const { root, commit, marker, claims } = await committing(claimingGate(3, "held"));
    const result = await commit();
    // The gate would have held, but the hook stopped waiting: the commit runs, and the gate,
    // still running, learns it is late instead of being stopped mid-record.
    expect(result.committed).toBe(true);
    expect(result.seconds).toBeLessThan(3);
    const id = (await marker())!.match(/ deadline (\S+)\n$/u)![1]!;
    expect(await claims()).toEqual([id]);
    await new Promise((settle) => setTimeout(settle, 2_000));
    expect(await readFile(resolve(root, "settled"), "utf8")).toBe("hook\n");
    expect(await claims()).toEqual([]);
  }, 15_000);

  describe("a gate that decided but still records at the hook's deadline (ADR-0855)", () => {
    it("shows nothing the gate prints after the hook acted at two seconds, and marks nothing", async () => {
      // ADR-0716: the freshness notice comes after the decision; one the gate prints past the
      // deadline is not shown at the commit, and the store's commit_gate set keeps its documents.
      const notice = "Lervo: README.md:3 may be stale (links apps/cli/src/x.ts, changed).";
      const { commit, marker } = await committing(claimingGate(0, "allowed", 3, "", notice));
      const result = await commit();
      expect(result.committed).toBe(true);
      expect(result.seconds).toBeLessThan(3);
      expect(result.stderr).not.toContain(notice);
      expect(await marker()).toBeNull();
    }, 15_000);

    it.each([
      ["allowed", true],
      ["held", false],
    ] as const)(
      "acts on a decision of %s named in the claim after two seconds, without waiting for the gate",
      async (decision, committed) => {
        const { root, commit, marker, claims } = await committing(claimingGate(0, decision, 6));
        const result = await commit();
        expect(result.committed).toBe(committed);
        expect(result.seconds).toBeLessThan(4);
        if (!committed) expect(result.stderr).toContain("Held: owner rules changed");
        expect(await readFile(resolve(root, "settled"), "utf8")).toBe("gate\n");
        // The gate decided in time: no miss to record, and its claim is gone.
        expect(await marker()).toBeNull();
        expect(await claims()).toEqual([]);
      },
      20_000,
    );
  });
});

describe("the repository's own hook after Lervo's gate", () => {
  /** A checkout with Lervo's hooks, a stand-in `lervo` that runs `gate`, and the repository hooks given. */
  async function withRepositoryHooks(
    gate: string | null,
    hooks: Record<string, string>,
    optedIn: boolean = true,
  ) {
    const root = await checkout();
    await applyKnowledgeGitHooks(await inspectKnowledgeGitHooks(root));
    if (optedIn) await execute("git", ["-C", root, "config", "lervo.repositoryHooks", "true"]);
    for (const [name, body] of Object.entries(hooks)) {
      await mkdir(resolve(root, ".lervo/hooks"), { recursive: true });
      await writeFile(resolve(root, ".lervo/hooks", name), body, { mode: 0o755 });
    }
    const bin = await temporary("lervo-git-hooks-bin-");
    if (gate !== null) {
      await writeFile(resolve(bin, "lervo"), `#!/bin/sh\n${gate}\n`);
      await chmod(resolve(bin, "lervo"), 0o755);
    }
    const git = (await execute("sh", ["-c", "command -v git"])).stdout.trim();
    const env = { PATH: [bin, dirname(git), "/usr/bin", "/bin"].join(":"), HOME: root };
    const identity = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
    const run = (args: string[], cwd: string = root, extra: Record<string, string> = {}) =>
      execute("git", ["-C", cwd, ...identity, ...args], { env: { ...env, ...extra } }).then(
        ({ stderr }) => ({ ran: true, stderr }),
        (error: { stderr: string }) => ({ ran: false, stderr: error.stderr }),
      );
    const commit = async () => {
      await writeFile(resolve(root, "file.txt"), `${Math.random()}\n`);
      await execute("git", ["-C", root, "add", "file.txt"], { env });
      return run(["commit", "-qm", "x"]);
    };
    return { root, commit, run };
  }

  it("lets the repository hook decide once the gate allows, is missing, or fails", async () => {
    for (const gate of ["exit 0", null, "exit 2"]) {
      const refusing = await withRepositoryHooks(gate, {
        "pre-commit": "#!/bin/sh\necho 'repository check failed' >&2\nexit 1\n",
      });
      const refused = await refusing.commit();
      expect(refused.ran, String(gate)).toBe(false);
      expect(refused.stderr).toContain("repository check failed");
      const passing = await withRepositoryHooks(gate, { "pre-commit": "#!/bin/sh\nexit 0\n" });
      expect((await passing.commit()).ran, String(gate)).toBe(true);
    }
  }, 30_000);

  it("never runs the branch's hook in a checkout that did not opt in", async () => {
    const { commit } = await withRepositoryHooks(
      "exit 0",
      { "pre-commit": "#!/bin/sh\necho 'repository check failed' >&2\nexit 1\n" },
      false,
    );
    expect(await commit()).toEqual({ ran: true, stderr: "" });
  });

  it("never runs the repository hook when the gate holds the action", async () => {
    const { root, commit } = await withRepositoryHooks("echo 'Held' >&2; exit 3", {
      "pre-commit": '#!/bin/sh\ntouch "$(git rev-parse --show-toplevel)/ran"\n',
    });
    const result = await commit();
    expect(result.ran).toBe(false);
    expect(result.stderr).toContain("Held");
    await expect(lstat(resolve(root, "ran"))).rejects.toThrow();
  });

  it("refuses the action with the reason when the repository hook cannot run", async () => {
    const { root, commit } = await withRepositoryHooks("exit 0", {});
    await mkdir(resolve(root, ".lervo/hooks"), { recursive: true });
    await writeFile(resolve(root, ".lervo/hooks/pre-commit"), "#!/bin/sh\nexit 0\n", {
      mode: 0o644,
    });
    const result = await commit();
    expect(result.ran).toBe(false);
    expect(result.stderr).toMatch(
      /^repository_hook_not_executable: \S+\/\.lervo\/hooks\/pre-commit is not an executable file/mu,
    );
  });

  it("gives the repository pre-push hook Git's arguments and pushed refs", async () => {
    const remote = await temporary("lervo-git-hooks-remote-");
    await execute("git", ["-C", remote, "init", "-q", "--bare"]);
    const { root, commit, run } = await withRepositoryHooks("exit 0", {
      "pre-push": '#!/bin/sh\n{ echo "$1 $2"; cat; } >"$(git rev-parse --git-dir)/seen"\n',
    });
    expect((await commit()).ran).toBe(true);
    expect((await run(["push", "-q", remote, "main"])).ran).toBe(true);
    const head = (await execute("git", ["-C", root, "rev-parse", "HEAD"])).stdout.trim();
    expect(await readFile(resolve(root, ".git/seen"), "utf8")).toBe(
      `${remote} ${remote}\nrefs/heads/main ${head} refs/heads/main ${"0".repeat(40)}\n`,
    );
  });

  /**
   * A checkout whose first commit is in, with a bare remote named `origin` and its pushed-heads
   * marker (ADR-0789, ADR-0795).
   */
  async function pushing(gate: string | null, prePush: string) {
    const remote = await temporary("lervo-git-hooks-remote-");
    await execute("git", ["-C", remote, "init", "-q", "--bare"]);
    const checkout = await withRepositoryHooks(gate, { "pre-push": prePush });
    expect((await checkout.run(["remote", "add", "origin", remote])).ran).toBe(true);
    expect((await checkout.commit()).ran).toBe(true);
    const head = (await execute("git", ["-C", checkout.root, "rev-parse", "HEAD"])).stdout.trim();
    const marker = () =>
      readFile(resolve(checkout.root, ".git/lervo/pushed"), "utf8").catch(() => null);
    return { ...checkout, remote, head, marker };
  }

  it("lets a person's push run when no gate answered, and says nothing of a commit's documents", async () => {
    for (const [gate, code] of [
      ["exit 2", "knowledge_gate_failed"],
      [null, "knowledge_gate_lervo_missing"],
    ] as const) {
      const { run } = await pushing(gate, "#!/bin/sh\ncat >/dev/null\n");
      const pushed = await run(["push", "-q", "origin", "main"]);
      expect(pushed.ran, code).toBe(true);
      expect(pushed.stderr).toMatch(new RegExp(`^${code}: .*the push goes on\\.`, "u"));
      // Only a commit makes documents suspect, so only a commit's line speaks of them.
      expect(pushed.stderr).not.toMatch(/documents|regular check/u);
    }
  }, 30_000);

  it("names each branch head a push sends, and the turn's end claims it until released", async () => {
    const { root, head, run, marker } = await pushing("exit 0", "#!/bin/sh\ncat >/dev/null\n");
    expect((await run(["push", "-q", "origin", "main", "main:refs/heads/work"])).ran).toBe(true);
    const lines = (await marker())!.trimEnd().split("\n");
    expect(lines.map((line) => [...line.split(" ").slice(0, 2), line.split(" ")[3]])).toEqual([
      [head, "refs/heads/main", "origin"],
      [head, "refs/heads/work", "origin"],
    ]);
    const heads = [
      { commit: head, ref: "refs/heads/main" },
      { commit: head, ref: "refs/heads/work" },
    ];
    expect((await claimPushedHeads(root))!.heads).toEqual(heads);
    expect(await marker()).toBeNull();
    // A claim that was not released is read again by the next end.
    const again = (await claimPushedHeads(root))!;
    expect(again.heads).toEqual(heads);
    await again.release();
    expect((await claimPushedHeads(root))!.heads).toEqual([]);
  });

  it("leaves a linked worktree's push to that worktree's end, as every Lervo workspace is one", async () => {
    const { root, run, marker } = await pushing("exit 0", "#!/bin/sh\ncat >/dev/null\n");
    const linked = resolve(await temporary("lervo-git-hooks-linked-"), "work");
    expect((await run(["worktree", "add", "-q", linked, "-b", "work"])).ran).toBe(true);
    expect((await run(["commit", "-q", "--allow-empty", "-m", "w"], linked)).ran).toBe(true);
    expect((await run(["push", "-q", "origin", "work"], linked)).ran).toBe(true);
    const head = (await execute("git", ["-C", linked, "rev-parse", "HEAD"])).stdout.trim();
    // The checkout the worktree was added from sees none of it.
    expect(await marker()).toBeNull();
    expect((await claimPushedHeads(root))!.heads).toEqual([]);
    expect((await claimPushedHeads(linked))!.heads).toEqual([
      { commit: head, ref: "refs/heads/work" },
    ]);
  }, 30_000);

  it("names nothing for a push the repository hook or the gate refuses, a tag, or a deletion", async () => {
    const refused = await pushing("exit 0", "#!/bin/sh\nexit 1\n");
    expect((await refused.run(["push", "-q", "origin", "main"])).ran).toBe(false);
    expect(await refused.marker()).toBeNull();
    const held = await pushing(
      `[ "$4" = push ] && { echo 'Held' >&2; exit 3; }; exit 0`,
      "#!/bin/sh\nexit 0\n",
    );
    expect((await held.run(["push", "-q", "origin", "main"])).ran).toBe(false);
    expect(await held.marker()).toBeNull();
    const other = await pushing("exit 0", "#!/bin/sh\nexit 0\n");
    expect((await other.run(["push", "-q", "origin", "main:refs/heads/gone"])).ran).toBe(true);
    await (await claimPushedHeads(other.root))!.release();
    await execute("git", ["-C", other.root, "tag", "v1"]);
    const tagAndDelete = ["push", "-q", "origin", "v1", ":refs/heads/gone"];
    expect((await other.run(tagAndDelete)).ran).toBe(true);
    expect((await claimPushedHeads(other.root))!.heads).toEqual([]);
  }, 30_000);

  it("keeps no head a dry run or a push the remote refused named (ADR-0795)", async () => {
    const { root, head, run, marker } = await pushing("exit 0", "#!/bin/sh\nexit 0\n");
    expect((await run(["push", "-q", "--dry-run", "origin", "main"])).ran).toBe(true);
    // The hook ran before anything was sent, so the line is only a candidate.
    expect(await marker()).toContain(head);
    const dry = (await claimPushedHeads(root))!;
    expect(dry.heads).toEqual([]);
    await dry.release();
    expect((await run(["push", "-q", "origin", "main"])).ran).toBe(true);
    expect((await claimPushedHeads(root))!.heads).toEqual([
      { commit: head, ref: "refs/heads/main" },
    ]);
    const rejecting = await pushing("exit 0", "#!/bin/sh\nexit 0\n");
    await writeFile(resolve(rejecting.remote, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", {
      mode: 0o755,
    });
    expect((await rejecting.run(["push", "-q", "origin", "main"])).ran).toBe(false);
    expect(await rejecting.marker()).toContain(rejecting.head);
    expect((await claimPushedHeads(rejecting.root))!.heads).toEqual([]);
  }, 30_000);

  it("names nothing a push to a URL sends, which no remote of the checkout records", async () => {
    const { remote, run, marker } = await pushing("exit 0", "#!/bin/sh\nexit 0\n");
    expect((await run(["push", "-q", remote, "main"])).ran).toBe(true);
    expect(await marker()).toBeNull();
  });

  it("names no head the default branch already holds as last fetched (ADR-0795)", async () => {
    const { root, head, run, marker } = await pushing("exit 0", "#!/bin/sh\nexit 0\n");
    expect((await run(["push", "-q", "origin", "main"])).ran).toBe(true);
    await (await claimPushedHeads(root))!.release();
    // A branch started at the merged head adds no work of its own until its next commit.
    expect((await run(["push", "-q", "origin", "main:refs/heads/next"])).ran).toBe(true);
    expect(await marker()).toBeNull();
    expect((await claimPushedHeads(root))!.heads).toEqual([]);
    expect((await run(["commit", "-q", "--allow-empty", "-m", "n"])).ran).toBe(true);
    const next = (await execute("git", ["-C", root, "rev-parse", "HEAD"])).stdout.trim();
    expect(next).not.toBe(head);
    expect((await run(["push", "-q", "origin", "HEAD:refs/heads/next"])).ran).toBe(true);
    expect((await claimPushedHeads(root))!.heads).toEqual([
      { commit: next, ref: "refs/heads/next" },
    ]);
  }, 30_000);

  it("writes the push time in UTC whatever the time zone", async () => {
    const { run, marker } = await pushing("exit 0", "#!/bin/sh\nexit 0\n");
    expect((await run(["push", "-q", "origin", "main"], undefined, { TZ: "Asia/Seoul" })).ran).toBe(
      true,
    );
    const written = Date.parse((await marker())!.split(" ")[2]!);
    expect(Math.abs(written - Date.now())).toBeLessThan(120_000);
  });

  it("sends nothing, runs no repository hook, and leaves no temporary file when it refuses an AI session's push", async () => {
    const { root, remote, run, marker } = await pushing(
      `[ "$4" = push ] && exit 2; exit 0`,
      '#!/bin/sh\ntouch "$(git rev-parse --show-toplevel)/ran"\n',
    );
    const TMPDIR = await temporary("lervo-git-hooks-tmp-");
    const session = { TMPDIR, CLAUDE_CODE_SESSION_ID: "s" };
    const refused = await run(["push", "-q", "origin", "main"], undefined, session);
    expect(refused.ran).toBe(false);
    expect(refused.stderr).toMatch(/^knowledge_gate_failed: .*The push is refused/mu);
    expect(await readdir(TMPDIR)).toEqual([]);
    await expect(lstat(resolve(root, "ran"))).rejects.toThrow();
    expect(await marker()).toBeNull();
    expect((await execute("git", ["-C", remote, "for-each-ref"])).stdout).toBe("");
    // A person's push meets the same failure and goes on to the repository's own hook.
    expect((await run(["push", "-q", "origin", "main"], undefined, { TMPDIR })).ran).toBe(true);
    await expect(lstat(resolve(root, "ran"))).resolves.toBeDefined();
  });

  it("leaves no temporary file behind, whether the gate holds the push, lets it run, or is stopped", async () => {
    for (const gate of [`[ "$4" = push ] && exit 3; exit 0`, "exit 0", "sleep 6"]) {
      const { run } = await pushing(gate, "#!/bin/sh\nexit 0\n");
      const TMPDIR = await temporary("lervo-git-hooks-tmp-");
      await run(["push", "-q", "origin", "main"], undefined, { TMPDIR });
      expect(await readdir(TMPDIR), gate).toEqual([]);
    }
  }, 30_000);
});
