import { mkdtempSync } from "node:fs";
import { execFile } from "node:child_process";
import { access, appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { holdEffect } from "../src/held-effect-debt.js";
import { runCli as runUnisolatedCli } from "../src/main.js";
import { NEEDS_FOREGROUND_UPGRADE, UPGRADE_ACTOR_VARIABLE } from "../src/upgrade-actor.js";
import { commitRepository } from "./committed-repository.js";
import { withIsolatedUpgradeHost } from "./upgrade-host-isolation.js";

const runCli = withIsolatedUpgradeHost(runUnisolatedCli);
const execute = promisify(execFile);
const isolatedAdmission = {
  knowledgeCycleAdmission: {
    directory: mkdtempSync(resolve(tmpdir(), "lervo-upgrade-follower-gate-admission-")),
  },
};

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function io(root: string, stdout: string[], stderr: string[]) {
  return {
    cwd: root,
    stdout: (message: string) => stdout.push(message),
    stderr: (message: string) => stderr.push(message),
  };
}

/** A committed repository on `main` whose first knowledge stage is ready. */
async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-upgrade-follower-gate-"));
  roots.push(root);
  await writeFile(resolve(root, "main.ts"), "export const value = true;\n");
  expect(await runCli(["init", "--minimal", "--name", "follower-gate"], io(root, [], []))).toBe(0);
  commitRepository(root);
  return root;
}

/** This host is configured for Hub coordination and another host owns convergence (ADR-0597). */
async function ownedElsewhere(root: string): Promise<void> {
  await mkdir(resolve(root, ".lervo/state/knowledge"), { recursive: true });
  await writeFile(
    resolve(root, ".lervo/state/knowledge/convergence-owner-host.json"),
    JSON.stringify({
      schemaVersion: 1,
      hostId: `hst_${"a".repeat(32)}`,
      hostLabel: "mac",
      coordination: {
        mode: "hub",
        hub: {
          baseUrl: "https://hub.lervo.invalid",
          bearerTokenFile: "/nonexistent/lervo-hub-token",
          destinationId: "hub-main",
          hubIdentityHash: `sha256:${"9".repeat(64)}`,
        },
      },
    }),
  );
  await writeFile(
    resolve(root, ".lervo/state/knowledge/convergence-owner.json"),
    JSON.stringify({
      schemaVersion: 1,
      recordedHolderKey: null,
      verdict: {
        role: "waiting_owner",
        reason: "convergence_owner_elsewhere",
        mode: "hub",
        hostHash: `sha256:${"1".repeat(64)}`,
        hostLabel: "mac",
        holder: {
          hostHash: `sha256:${"2".repeat(64)}`,
          label: "wsl",
          generation: 3,
          expiresAt: null,
        },
        validUntil: null,
        wakeAt: null,
        grantedAt: null,
        yieldUntil: null,
        observedAt: new Date().toISOString(),
      },
    }),
  );
}

interface Plan {
  status: string;
  applicableStages: string[];
  stages: {
    knowledge: {
      disposition: string;
      reason: string;
      planId: string | null;
      planKind?: string;
      writesRepository?: boolean;
    };
  };
}

/** Runs `body` as the host follower's upgrade pass does (ADR-0708). */
async function asFollower<T>(body: () => Promise<T>): Promise<T> {
  const before = process.env[UPGRADE_ACTOR_VARIABLE];
  process.env[UPGRADE_ACTOR_VARIABLE] = "host_follower";
  try {
    return await body();
  } finally {
    if (before === undefined) delete process.env[UPGRADE_ACTOR_VARIABLE];
    else process.env[UPGRADE_ACTOR_VARIABLE] = before;
  }
}

async function apply(root: string): Promise<{
  appliedStages: string[];
  skippedStages: Array<{ stage: string; reason: string }>;
}> {
  const output: string[] = [];
  const errors: string[] = [];
  await runCli(["upgrade", "--apply", "--json"], io(root, output, errors), isolatedAdmission);
  return JSON.parse(output.join("")) as {
    appliedStages: string[];
    skippedStages: Array<{ stage: string; reason: string }>;
  };
}

async function plan(root: string): Promise<Plan> {
  const output: string[] = [];
  const errors: string[] = [];
  expect(await runCli(["upgrade", "--json"], io(root, output, errors)), errors.join("")).toBe(0);
  return JSON.parse(output.join("")) as Plan;
}

describe("upgrade knowledge stages leave their change in the working tree (ADR-0708)", () => {
  it("applies them in a foreground upgrade off the base branch and where another host owns convergence, committing nothing", async () => {
    const root = await repository();
    await execute("git", ["-C", root, "checkout", "-q", "-b", "feature"]);
    await ownedElsewhere(root);
    expect((await plan(root)).stages.knowledge.disposition).toBe("safe_apply");
    const head = (await execute("git", ["-C", root, "rev-parse", "HEAD"])).stdout;
    await apply(root);
    // The generated outputs are written for whoever ran the upgrade to commit.
    await expect(access(resolve(root, "docs/knowledge/index.md"))).resolves.toBeUndefined();
    expect((await execute("git", ["-C", root, "rev-parse", "HEAD"])).stdout).toBe(head);
    expect((await execute("git", ["-C", root, "status", "--porcelain"])).stdout).not.toBe("");
  }, 30_000);

  it("holds them for a foreground upgrade when the host follower runs it, and writes none", async () => {
    const root = await repository();
    const waiting = await asFollower(() => plan(root));
    expect(waiting.stages.knowledge).toMatchObject({
      disposition: "lervo_debt",
      reason: NEEDS_FOREGROUND_UPGRADE,
    });
    expect(waiting.applicableStages).not.toContain("knowledge");
    const receipt = await asFollower(() => apply(root));
    expect(receipt.skippedStages).toContainEqual({
      stage: "knowledge",
      reason: NEEDS_FOREGROUND_UPGRADE,
    });
    // No knowledge output was written, in the working tree or in a commit.
    await expect(access(resolve(root, "docs/knowledge/index.md"))).rejects.toThrow();
    const committed = await execute("git", ["-C", root, "log", "--format=", "--name-only"]);
    expect(committed.stdout).not.toContain("docs/knowledge/");
    // Converged, apart from what waits for a foreground upgrade, so the follower reports debt.
    expect((await asFollower(() => plan(root))).status).toBe("lervo_debt");
  }, 30_000);

  it("holds them in a pass an earlier release's follower runs, known by its launchd label", async () => {
    const root = await repository();
    const status = async () =>
      (await execute("git", ["-C", root, "status", "--porcelain", "--untracked-files=all"])).stdout;
    const before = await status();
    const saved = process.env.XPC_SERVICE_NAME;
    process.env.XPC_SERVICE_NAME = "com.lervo.host.follow";
    try {
      expect((await plan(root)).stages.knowledge).toMatchObject({
        disposition: "lervo_debt",
        reason: NEEDS_FOREGROUND_UPGRADE,
      });
      await apply(root);
    } finally {
      if (saved === undefined) delete process.env.XPC_SERVICE_NAME;
      else process.env.XPC_SERVICE_NAME = saved;
    }
    await expect(access(resolve(root, "docs/knowledge/index.md"))).rejects.toThrow();
    // Nothing is left in the working tree for a later fast-forward pull to trip on.
    expect(await status()).toBe(before);
  }, 30_000);

  it("no longer holds a plan an earlier release kept because no commit was possible", async () => {
    const root = await repository();
    const { planId } = (await plan(root)).stages.knowledge;
    expect(planId).not.toBeNull();
    for (const reasonCode of ["commit_unavailable", "paths_uncommitted"] as const) {
      await holdEffect({
        repositoryRoot: root,
        effect: "upgrade_knowledge",
        subject: planId!,
        reasonCode,
      });
      expect((await plan(root)).stages.knowledge.disposition).toBe("safe_apply");
    }
  }, 30_000);

  it("applies a stage that changes only paths Git ignores, and holds the next one that writes the repository (pli_4f7ad103)", async () => {
    const root = await repository();
    // The repository ignores its knowledge projection, as lervo and digimon do.
    await writeFile(resolve(root, ".git/info/exclude"), "docs/knowledge/\n");
    await apply(root);
    commitRepository(root, "chore: commit the knowledge sources");
    await rm(resolve(root, "docs/knowledge"), { recursive: true, force: true });
    const status = async () =>
      (await execute("git", ["-C", root, "status", "--porcelain", "--untracked-files=all"])).stdout;
    const before = await status();
    const ready = await asFollower(() => plan(root));
    expect(ready.stages.knowledge).toMatchObject({
      disposition: "safe_apply",
      planKind: "knowledge_materialization",
      writesRepository: false,
    });
    expect(ready.applicableStages).toContain("knowledge");
    const receipt = await asFollower(() => apply(root));
    expect(receipt.appliedStages).toContain("knowledge_materialization");
    await expect(access(resolve(root, "docs/knowledge/index.md"))).resolves.toBeUndefined();
    // The stage that applying it exposes writes the repository, so it waits; the loop asks again
    // of every stage instead of trusting the plan's first answer.
    expect(receipt.skippedStages).toEqual([
      { stage: "knowledge", reason: NEEDS_FOREGROUND_UPGRADE },
    ]);
    // Every byte the follower wrote is one Git ignores: nothing waits for a commit.
    expect(await status()).toBe(before);
    expect((await asFollower(() => plan(root))).stages.knowledge).toMatchObject({
      disposition: "lervo_debt",
      reason: NEEDS_FOREGROUND_UPGRADE,
    });
  }, 60_000);

  // Orin, #1512: the plan moves an ignored flat manifest to a shard Git does not ignore. Its one
  // unignored path is the move's destination, so the stage writes the repository and waits.
  it("holds a stage whose only unignored path is where a move puts an ignored file", async () => {
    const root = await repository();
    // Converged in the foreground and committed whole, so only the manifest below is left.
    await apply(root);
    const commitAll = async (message: string) => {
      await execute("git", ["-C", root, "add", "-A"]);
      await execute("git", ["-C", root, "commit", "-q", "--no-verify", "-m", message], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Developer",
          GIT_AUTHOR_EMAIL: "dev@example.invalid",
          GIT_COMMITTER_NAME: "Developer",
          GIT_COMMITTER_EMAIL: "dev@example.invalid",
        },
      });
    };
    await commitAll("chore: converge");
    await appendFile(resolve(root, ".gitignore"), "\n.lervo/generated/semantic-manifests/*.json\n");
    await commitAll("chore: ignore flat semantic manifests");
    const flat = `.lervo/generated/semantic-manifests/sem_${"ab".repeat(12)}.json`;
    await mkdir(resolve(root, ".lervo/generated/semantic-manifests"), { recursive: true });
    await writeFile(resolve(root, flat), JSON.stringify({ kind: "semantic", outputs: [] }));
    const status = async () =>
      (await execute("git", ["-C", root, "status", "--porcelain", "--untracked-files=all"])).stdout;
    const before = await status();
    // Git ignores the flat manifest, and nothing is under the shard yet.
    expect(before).not.toContain("semantic-manifests/");
    const waiting = await asFollower(() => plan(root));
    expect(waiting.stages.knowledge).toMatchObject({
      disposition: "lervo_debt",
      reason: NEEDS_FOREGROUND_UPGRADE,
    });
    const receipt = await asFollower(() => apply(root));
    expect(receipt.skippedStages).toContainEqual({
      stage: "knowledge",
      reason: NEEDS_FOREGROUND_UPGRADE,
    });
    // No untracked shard is left for someone to commit, and the flat manifest stays.
    expect(await status()).toBe(before);
    await expect(access(resolve(root, flat))).resolves.toBeUndefined();
    // A foreground upgrade applies the same plan, so the move it holds is a real one.
    const foreground = await plan(root);
    expect(foreground.stages.knowledge).toMatchObject({
      disposition: "safe_apply",
      writesRepository: true,
    });
  }, 60_000);
});
