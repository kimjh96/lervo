import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  RepositoryReplicaCoordinator,
  type RepositoryReplicaPeerPort,
} from "../src/repository-replica-coordinator.js";
import { LocalRepositoryReplicaPeer } from "../src/repository-replica-local-peer.js";
import { initFixtureRepository, cloneFixtureRepository } from "./replica-git.fixture.js";

const execute = promisify(execFile);
const roots: string[] = [];

async function git(root: string, ...args: string[]): Promise<void> {
  await execute("git", ["-C", root, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.com",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.com",
    },
  });
}

async function repositories(): Promise<{ local: string; peer: string; stateFile: string }> {
  const local = await mkdtemp(join(tmpdir(), "lervo-replica-coordinator-"));
  roots.push(local);
  await initFixtureRepository(local);
  await writeFile(join(local, "source.ts"), "const initial = true;\n");
  await writeFile(join(local, ".gitignore"), ".lervo/\n");
  await git(local, "add", ".");
  await git(local, "commit", "-m", "fixture");
  const peer = await mkdtemp(join(tmpdir(), "lervo-replica-peer-"));
  await rm(peer, { recursive: true, force: true });
  roots.push(peer);
  await cloneFixtureRepository(local, peer);
  const state = await mkdtemp(join(tmpdir(), "lervo-replica-state-"));
  roots.push(state);
  return { local, peer, stateFile: join(state, "replicas.json") };
}

async function show(root: string, object: string): Promise<string> {
  return (await execute("git", ["-C", root, "show", object], { encoding: "utf8" })).stdout;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("repository replica coordinator", () => {
  it("preserves every replica entry when independent reconciliations complete concurrently", async () => {
    const first = await repositories();
    const second = await repositories();
    const coordinator = new RepositoryReplicaCoordinator({
      stateFile: first.stateFile,
      local: new LocalRepositoryReplicaPeer(),
      peer: new LocalRepositoryReplicaPeer(),
      now: () => new Date("2026-09-16T00:00:00.000Z"),
    });

    await Promise.all([
      coordinator.reconcile({
        replicaId: "first",
        localRoot: first.local,
        peerRoot: first.peer,
      }),
      coordinator.reconcile({
        replicaId: "second",
        localRoot: second.local,
        peerRoot: second.peer,
      }),
    ]);

    const state = JSON.parse(await readFile(first.stateFile, "utf8")) as {
      replicas: Record<string, unknown>;
    };
    expect(Object.keys(state.replicas).sort()).toEqual(["first", "second"]);
  });

  it("continues exact uncommitted bytes in both directions and settles dual divergence after a backup", async () => {
    const fixture = await repositories();
    const coordinator = new RepositoryReplicaCoordinator({
      stateFile: fixture.stateFile,
      local: new LocalRepositoryReplicaPeer(),
      peer: new LocalRepositoryReplicaPeer(),
      now: () => new Date("2026-09-10T09:00:00.000Z"),
    });
    const coordinates = {
      replicaId: "project",
      localRoot: fixture.local,
      peerRoot: fixture.peer,
    };
    await expect(coordinator.reconcile(coordinates)).resolves.toMatchObject({
      status: "current",
    });

    await writeFile(join(fixture.local, "source.ts"), "const a =");
    await expect(coordinator.reconcile(coordinates)).resolves.toMatchObject({ status: "pushed" });
    expect(await readFile(join(fixture.peer, "source.ts"), "utf8")).toBe("const a =");

    await writeFile(join(fixture.peer, "source.ts"), "const a = 1;");
    await expect(coordinator.reconcile(coordinates)).resolves.toMatchObject({ status: "pulled" });
    expect(await readFile(join(fixture.local, "source.ts"), "utf8")).toBe("const a = 1;");

    await git(fixture.local, "switch", "-c", "feature");
    await writeFile(join(fixture.local, "source.ts"), "const a = 2;");
    await expect(coordinator.reconcile(coordinates)).resolves.toMatchObject({ status: "pushed" });
    expect(
      (
        await execute("git", ["-C", fixture.peer, "branch", "--show-current"], {
          encoding: "utf8",
        })
      ).stdout.trim(),
    ).toBe("feature");
    expect(await readFile(join(fixture.peer, "source.ts"), "utf8")).toBe("const a = 2;");

    await writeFile(join(fixture.local, "source.ts"), "local\n");
    await writeFile(join(fixture.peer, "source.ts"), "peer\n");
    const settled = await coordinator.reconcile(coordinates);
    expect(settled).toMatchObject({ status: "merged", backup: { side: "peer" } });
    expect(await readFile(join(fixture.local, "source.ts"), "utf8")).toBe("local\n");
    expect(await readFile(join(fixture.peer, "source.ts"), "utf8")).toBe("local\n");
    // The replaced peer bytes, uncommitted as they were, stay on a backup branch on the peer.
    const branch = settled.status === "merged" ? settled.backup!.branch : "";
    expect(await show(fixture.peer, `${branch}:source.ts`)).toBe("peer\n");
  }, 15_000);

  it("merges non-conflicting changes from both sides and keeps uncommitted work uncommitted", async () => {
    const fixture = await repositories();
    const coordinator = new RepositoryReplicaCoordinator({
      stateFile: fixture.stateFile,
      local: new LocalRepositoryReplicaPeer(),
      peer: new LocalRepositoryReplicaPeer(),
      now: () => new Date("2026-09-15T00:00:00.000Z"),
    });
    const coordinates = { replicaId: "project", localRoot: fixture.local, peerRoot: fixture.peer };
    await expect(coordinator.reconcile(coordinates)).resolves.toMatchObject({ status: "current" });

    await writeFile(join(fixture.local, "local-committed.ts"), "export const local = 1;\n");
    await git(fixture.local, "add", "local-committed.ts");
    await git(fixture.local, "commit", "-m", "local work");
    await writeFile(join(fixture.local, "local-draft.ts"), "const draft =");
    await writeFile(join(fixture.peer, "peer-committed.ts"), "export const peer = 1;\n");
    await git(fixture.peer, "add", "peer-committed.ts");
    await git(fixture.peer, "commit", "-m", "peer work");
    await writeFile(join(fixture.peer, "source.ts"), "const initial = false;\n");

    await expect(coordinator.reconcile(coordinates)).resolves.toMatchObject({ status: "merged" });
    for (const root of [fixture.local, fixture.peer]) {
      expect(await readFile(join(root, "local-committed.ts"), "utf8")).toBe(
        "export const local = 1;\n",
      );
      expect(await readFile(join(root, "peer-committed.ts"), "utf8")).toBe(
        "export const peer = 1;\n",
      );
      expect(await readFile(join(root, "local-draft.ts"), "utf8")).toBe("const draft =");
      expect(await readFile(join(root, "source.ts"), "utf8")).toBe("const initial = false;\n");
      const status = (
        await execute("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8" })
      ).stdout;
      expect(status).toContain("?? local-draft.ts");
      expect(status).toContain(" M source.ts");
      const parents = (
        await execute("git", ["-C", root, "show", "-s", "--format=%P", "HEAD"], {
          encoding: "utf8",
        })
      ).stdout
        .trim()
        .split(" ");
      expect(parents).toHaveLength(2);
    }
    const localReceipt = JSON.parse(
      await readFile(join(fixture.local, ".lervo/state/repository-replica.json"), "utf8"),
    ) as { status: string };
    const peerReceipt = JSON.parse(
      await readFile(join(fixture.peer, ".lervo/state/repository-replica.json"), "utf8"),
    ) as { status: string };
    expect(localReceipt.status).toBe("merged");
    expect(peerReceipt.status).toBe("pushed");
    await expect(coordinator.reconcile(coordinates)).resolves.toMatchObject({ status: "current" });
  }, 20_000);

  it("skips only an identical peer receipt on recovery and never re-observes a current pair", async () => {
    const fixture = await repositories();
    const delegate = new LocalRepositoryReplicaPeer();
    const calls = { snapshots: 0, receipts: [] as string[] };
    const peer: RepositoryReplicaPeerPort = {
      snapshot: (root) => {
        calls.snapshots += 1;
        return delegate.snapshot(root);
      },
      bundle: (root, expected) => delegate.bundle(root, expected),
      apply: (input) => delegate.apply(input),
      recordReceipt: async (receipt) => {
        calls.receipts.push(receipt.status);
        await delegate.recordReceipt(receipt);
      },
    };
    let now = Date.parse("2026-10-05T00:00:00.000Z");
    const coordinator = new RepositoryReplicaCoordinator({
      stateFile: fixture.stateFile,
      local: new LocalRepositoryReplicaPeer(),
      peer,
      now: () => new Date((now += 1_000)),
    });
    const coordinates = { replicaId: "project", localRoot: fixture.local, peerRoot: fixture.peer };
    const localReceipt = join(fixture.local, ".lervo/state/repository-replica.json");
    const reconciledAt = async () =>
      (JSON.parse(await readFile(localReceipt, "utf8")) as { reconciledAt: string }).reconciledAt;

    // The first recovery cycle in a process always writes the peer receipt.
    await coordinator.reconcile({ ...coordinates, trigger: "recovery" });
    expect(calls).toEqual({ snapshots: 1, receipts: ["current"] });
    const firstLocal = await reconciledAt();

    await coordinator.reconcile({ ...coordinates, trigger: "recovery" });
    expect(calls).toEqual({ snapshots: 2, receipts: ["current"] });
    expect(await reconciledAt()).not.toBe(firstLocal);

    // A change hint always refreshes the peer receipt, so peer readiness can observe it.
    await coordinator.reconcile({ ...coordinates, trigger: "change" });
    expect(calls.receipts).toEqual(["current", "current"]);

    await writeFile(join(fixture.local, "source.ts"), "const pushed = true;\n");
    await coordinator.reconcile({ ...coordinates, trigger: "recovery" });
    expect(calls.receipts).toEqual(["current", "current", "pushed"]);
    // The pushed identity differs from the next current one, which is written once.
    await coordinator.reconcile({ ...coordinates, trigger: "recovery" });
    await coordinator.reconcile({ ...coordinates, trigger: "recovery" });
    expect(calls.receipts).toEqual(["current", "current", "pushed", "current"]);
  }, 20_000);

  it("continues from the transferred base when the source advances during verification", async () => {
    const fixture = await repositories();
    const local = new LocalRepositoryReplicaPeer();
    const peerDelegate = new LocalRepositoryReplicaPeer();
    let advanceAfterApply = false;
    const peer: RepositoryReplicaPeerPort = {
      snapshot: (root) => peerDelegate.snapshot(root),
      bundle: (root, expected) => peerDelegate.bundle(root, expected),
      recordReceipt: (receipt) => peerDelegate.recordReceipt(receipt),
      apply: async (input) => {
        const applied = await peerDelegate.apply(input);
        if (advanceAfterApply) {
          advanceAfterApply = false;
          await writeFile(join(fixture.local, "source.ts"), "const advanced = true;\n");
        }
        return applied;
      },
    };
    const coordinator = new RepositoryReplicaCoordinator({
      stateFile: fixture.stateFile,
      local,
      peer,
      now: () => new Date("2026-09-16T00:00:00.000Z"),
    });
    const coordinates = { replicaId: "project", localRoot: fixture.local, peerRoot: fixture.peer };
    await expect(coordinator.reconcile(coordinates)).resolves.toMatchObject({ status: "current" });

    await writeFile(join(fixture.local, "source.ts"), "const transferred = true;\n");
    advanceAfterApply = true;
    const pending = await coordinator.reconcile(coordinates);
    expect(pending).toMatchObject({ status: "pending" });
    const transferred = await peerDelegate.snapshot(fixture.peer);
    const state = JSON.parse(await readFile(fixture.stateFile, "utf8")) as {
      replicas: Record<string, { commonSnapshotHash: string }>;
    };
    expect(state.replicas.project?.commonSnapshotHash).toBe(transferred.snapshotHash);

    await expect(coordinator.reconcile(coordinates)).resolves.toMatchObject({ status: "pushed" });
    expect(await readFile(join(fixture.peer, "source.ts"), "utf8")).toBe(
      "const advanced = true;\n",
    );
  }, 20_000);

  it("resolves generated knowledge conflicts locally and prefers local elsewhere after a backup", async () => {
    const fixture = await repositories();
    const coordinator = new RepositoryReplicaCoordinator({
      stateFile: fixture.stateFile,
      local: new LocalRepositoryReplicaPeer(),
      peer: new LocalRepositoryReplicaPeer(),
      now: () => new Date("2026-09-15T00:00:00.000Z"),
    });
    const hold = { replicaId: "project", localRoot: fixture.local, peerRoot: fixture.peer };
    await expect(coordinator.reconcile(hold)).resolves.toMatchObject({ status: "current" });
    await mkdir(join(fixture.local, ".lervo/knowledge"), { recursive: true });
    await writeFile(join(fixture.local, ".gitignore"), ".lervo/state/\n");
    await writeFile(join(fixture.local, ".lervo/knowledge/index.yaml"), "seed: 0\n");
    await git(fixture.local, "add", ".");
    await git(fixture.local, "commit", "-m", "knowledge seed");
    await expect(coordinator.reconcile(hold)).resolves.toMatchObject({ status: "pushed" });

    await writeFile(join(fixture.local, ".lervo/knowledge/index.yaml"), "seed: 1\n");
    await writeFile(join(fixture.peer, ".lervo/knowledge/index.yaml"), "seed: 2\n");
    await expect(coordinator.reconcile(hold)).resolves.toMatchObject({ status: "merged" });
    expect(await readFile(join(fixture.peer, ".lervo/knowledge/index.yaml"), "utf8")).toBe(
      "seed: 1\n",
    );

    await writeFile(join(fixture.local, "source.ts"), "local wins\n");
    await writeFile(join(fixture.peer, "source.ts"), "peer loses\n");
    await expect(coordinator.reconcile(hold)).resolves.toMatchObject({
      status: "merged",
      reconciled: { strategy: "prefer_local" },
      backup: { side: "peer" },
    });
    expect(await readFile(join(fixture.peer, "source.ts"), "utf8")).toBe("local wins\n");
  }, 20_000);
});
