import { execFileSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { checkoutOnBaseBranch, repositoryBaseBranch } from "../src/checkout-base-branch.js";
import {
  mirrorConvergenceDelegation,
  restoreMirroredConvergenceDelegation,
} from "../src/delegation-tracking.js";
import { knowledgeEffectPreflight } from "../src/knowledge-effect-guard.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Owner",
      GIT_AUTHOR_EMAIL: "owner@example.invalid",
      GIT_COMMITTER_NAME: "Owner",
      GIT_COMMITTER_EMAIL: "owner@example.invalid",
    },
  }).trim();
}

function repository(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "lervo-base-branch-"));
  roots.push(root);
  git(root, "init", "--quiet", "--initial-branch=main");
  for (const [path, content] of Object.entries({ "README.md": "# Repo\n", ...files })) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "initial");
  return root;
}

describe("ADR-0610 base branch", () => {
  it("is the remote default, else main or master, and only that branch may receive effects", async () => {
    const root = repository();
    expect(await repositoryBaseBranch(root)).toBe("main");
    expect(await checkoutOnBaseBranch(root)).toEqual({ onBase: true });

    git(root, "checkout", "--quiet", "-b", "feature/owner-work");
    expect(await checkoutOnBaseBranch(root)).toEqual({
      onBase: false,
      branch: "feature/owner-work",
      base: "main",
    });
    expect(await knowledgeEffectPreflight(root, ["docs/a.md"])).toEqual({
      reason: "commit_unavailable",
      detail: "not_on_base",
    });

    git(root, "checkout", "--quiet", "--detach");
    expect(await checkoutOnBaseBranch(root)).toMatchObject({ onBase: false, branch: null });

    git(root, "checkout", "--quiet", "-b", "trunk");
    git(root, "update-ref", "refs/remotes/origin/trunk", "HEAD");
    git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    expect(await repositoryBaseBranch(root)).toBe("trunk");
    expect(await checkoutOnBaseBranch(root)).toEqual({ onBase: true });
  });
});

describe("ADR-0610 host-local delegation", () => {
  const delegation = ".lervo/knowledge/convergence-delegation.json";

  /** The commit older Lervo versions made to untrack the delegation (ADR-0610). */
  function untrackAsOlderLervo(root: string): void {
    writeFileSync(join(root, ".lervo/.gitignore"), "knowledge/convergence-delegation.json\n");
    git(root, "rm", "--cached", "--quiet", "--", delegation);
    git(root, "add", "--", ".lervo/.gitignore");
    git(root, "commit", "--quiet", "-m", "chore: keep the convergence delegation host-local");
  }

  it("restores the mirror once after a pull removed the untracked delegation", async () => {
    const root = repository({
      ".lervo/.gitignore": "data/\nstate/\n",
      [delegation]: '{"providers":["claude"]}\n',
    });
    const bytes = Buffer.from('{"providers":["claude"]}\n');
    await mirrorConvergenceDelegation(root, bytes, "sha256:mirror-test");
    untrackAsOlderLervo(root);
    rmSync(join(root, delegation));
    expect(Buffer.from((await restoreMirroredConvergenceDelegation(root))!)).toEqual(bytes);
    expect(readFileSync(join(root, delegation))).toEqual(bytes);
    // A later removal by the owner stands.
    rmSync(join(root, delegation));
    expect(await restoreMirroredConvergenceDelegation(root)).toBeNull();
  });

  it("replaces the mirror whole, so a killed write leaves the earlier one", async () => {
    const root = repository();
    const state = join(root, ".lervo/state/knowledge");
    const mirror = join(state, "convergence-delegation.json");
    const earlier = Buffer.from('{"providers":["claude"]}\n');
    await mirrorConvergenceDelegation(root, earlier, "sha256:earlier");
    // A second name for the same file: writing into it would change what this one holds too.
    linkSync(mirror, join(root, "held.json"));
    const later = Buffer.from('{"providers":["codex"]}\n');
    await mirrorConvergenceDelegation(root, later, "sha256:later");
    expect(readFileSync(join(root, "held.json"))).toEqual(earlier);
    expect(readFileSync(mirror)).toEqual(later);
    expect(readdirSync(join(state, "writing"))).toEqual([]);
  });

  it("leaves the mirror another process wrote, and replaces one that says something else", async () => {
    const root = repository();
    const mirror = join(root, ".lervo/state/knowledge/convergence-delegation.json");
    const bytes = Buffer.from('{"providers":["claude"]}\n');
    const fromAnotherProcess = async () => {
      vi.resetModules();
      const process = await import("../src/delegation-tracking.js");
      await process.mirrorConvergenceDelegation(root, bytes, "sha256:same");
    };
    await fromAnotherProcess();
    const { ino } = statSync(mirror);
    await fromAnotherProcess();
    expect(statSync(mirror).ino).toBe(ino);
    writeFileSync(mirror, '{"providers":["codexx"]}\n');
    await fromAnotherProcess();
    expect(readFileSync(mirror)).toEqual(bytes);
  });

  it("never restores a delegation Lervo did not untrack", async () => {
    const root = repository({
      ".lervo/.gitignore": "knowledge/convergence-delegation.json\n",
    });
    await mirrorConvergenceDelegation(root, Buffer.from("{}\n"), "sha256:never-tracked");
    expect(await restoreMirroredConvergenceDelegation(root)).toBeNull();
    mkdirSync(join(root, ".lervo/knowledge"), { recursive: true });
    writeFileSync(join(root, delegation), "{}\n");
    git(root, "add", "-f", delegation);
    git(root, "commit", "--quiet", "-m", "track");
    rmSync(join(root, delegation));
    expect(await restoreMirroredConvergenceDelegation(root)).toBeNull();
  });
});
