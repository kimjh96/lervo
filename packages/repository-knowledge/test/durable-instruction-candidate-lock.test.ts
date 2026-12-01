import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { withDurableInstructionCandidateLock } from "../src/index.js";

const candidateId = `kinstruction_${"a".repeat(24)}`;
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function root(): Promise<string> {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-candidate-lock-"));
  roots.push(directory);
  return directory;
}

const lockPath = (repositoryRoot: string) =>
  resolve(
    repositoryRoot,
    ".lervo/state/knowledge/instruction-candidate-locks",
    `${candidateId}.lock`,
  );

describe("the owner-rule candidate lock (#834)", () => {
  it("runs one holder at a time and releases the lock after", async () => {
    const repositoryRoot = await root();
    const order: string[] = [];
    let release!: () => void;
    const first = withDurableInstructionCandidateLock(repositoryRoot, candidateId, async () => {
      order.push("first start");
      await new Promise<void>((resume) => (release = resume));
      order.push("first end");
    });
    await new Promise((resume) => setTimeout(resume, 20));
    const second = withDurableInstructionCandidateLock(repositoryRoot, candidateId, async () => {
      order.push("second");
    });
    await new Promise((resume) => setTimeout(resume, 120));
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["first start", "first end", "second"]);
    await expect(
      withDurableInstructionCandidateLock(repositoryRoot, candidateId, async () => "free"),
    ).resolves.toBe("free");
  });

  it("takes over a lock whose holder is gone, and refuses one a live holder keeps", async () => {
    const repositoryRoot = await root();
    await mkdir(resolve(lockPath(repositoryRoot), ".."), { recursive: true });
    await writeFile(lockPath(repositoryRoot), `${JSON.stringify({ processId: 2 ** 30 })}\n`);
    await expect(
      withDurableInstructionCandidateLock(repositoryRoot, candidateId, async () => "taken"),
    ).resolves.toBe("taken");
    await writeFile(lockPath(repositoryRoot), `${JSON.stringify({ processId: process.pid })}\n`);
    await expect(
      withDurableInstructionCandidateLock(repositoryRoot, candidateId, async () => "never", {
        waitMs: 100,
      }),
    ).rejects.toMatchObject({ code: "knowledge_materialization_busy" });
  });
});
