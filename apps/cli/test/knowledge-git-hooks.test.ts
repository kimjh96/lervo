// Lervo's Git hooks (ADR-0687, delivery, "Lervo Git hooks"; owner rule
// `rule_9e8793dd03de606e27251917`): installed only where nothing of the user's is, run under a real
// `git commit` against a stand-in `lervo`, and failing open with a marker.
import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  readSkippedKnowledgeGitHooks,
  skippedGitHookAttentionItems,
} from "../src/knowledge-git-hook-attention.js";
import { installKnowledgeGitHooks } from "../src/upgrade-knowledge-git-hooks.js";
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
    const commit = async () => {
      await writeFile(resolve(root, "file.txt"), `${Math.random()}\n`);
      await execute("git", ["-C", root, "add", "file.txt"], { env: { PATH } });
      const started = performance.now();
      const result = await execute(
        "git",
        ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", "commit", "-qm", "x"],
        { env: { PATH, HOME: root } },
      ).then(
        () => ({ committed: true, stderr: "" }),
        (error: { stderr: string }) => ({ committed: false, stderr: error.stderr }),
      );
      return { ...result, seconds: (performance.now() - started) / 1000 };
    };
    const marker = () =>
      readFile(resolve(root, ".git/lervo/failed-open"), "utf8").catch(() => null);
    return { commit, marker };
  }

  it("lets the commit run when the gate allows it", async () => {
    const { commit, marker } = await committing("exit 0");
    expect((await commit()).committed).toBe(true);
    expect(await marker()).toBeNull();
  });

  it("refuses the commit when the gate holds it, with the gate's reason", async () => {
    const { commit, marker } = await committing("echo 'Held: owner rules changed' >&2; exit 3");
    const result = await commit();
    expect(result.committed).toBe(false);
    expect(result.stderr).toContain("Held: owner rules changed");
    expect(await marker()).toBeNull();
  });

  it("fails open with a marker when lervo fails, is missing, or takes longer than two seconds", async () => {
    for (const body of ["exit 2", null, "sleep 6"]) {
      const { commit, marker } = await committing(body);
      const result = await commit();
      expect(result.committed, String(body)).toBe(true);
      expect(result.seconds).toBeLessThan(5);
      expect(await marker()).toMatch(/^commit git_hook \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\n$/u);
    }
  }, 30_000);
});
