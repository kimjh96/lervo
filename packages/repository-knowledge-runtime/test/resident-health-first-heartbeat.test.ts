import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";

/**
 * The first heartbeat opens resident-health.sqlite, which creates the file, and awaits its chmod
 * before it creates the tables. This gate holds that chmod, so a read runs in exactly that window.
 */
const gate = vi.hoisted(() => ({
  hold: null as Promise<void> | null,
  reached: null as (() => void) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    chmod: async (...args: Parameters<typeof actual.chmod>) => {
      const hold = gate.hold;
      if (hold !== null) {
        gate.hold = null;
        gate.reached?.();
        await hold;
      }
      return actual.chmod(...args);
    },
  };
});

const { recordKnowledgeResidentHealth, inspectKnowledgeResidentHealth } =
  await import("../src/resident-health.js");

it("reads no resident while a checkout's first heartbeat has opened the store but not created its tables (pli_6ebfac7a)", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-resident-health-first-"));
  let release = (): void => undefined;
  const reached = new Promise<void>((done) => {
    gate.reached = done;
  });
  gate.hold = new Promise<void>((done) => {
    release = done;
  });
  try {
    const write = recordKnowledgeResidentHealth({
      repositoryRoot: root,
      workerId: "first",
      state: "running",
    });
    await reached;
    const read = await inspectKnowledgeResidentHealth(root).then(
      (health) => ({ health }),
      (error: unknown) => ({ error: String(error) }),
    );
    release();
    await write;
    expect(read).toEqual({
      health: {
        status: "not_running",
        state: null,
        heartbeatAt: null,
        reason: "knowledge_resident_absent",
      },
    });
    expect(await inspectKnowledgeResidentHealth(root)).toMatchObject({
      status: "healthy",
      state: "running",
    });
  } finally {
    gate.hold = null;
    release();
    await rm(root, { recursive: true, force: true });
  }
});
