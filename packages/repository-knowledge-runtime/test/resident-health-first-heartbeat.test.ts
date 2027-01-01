import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";

/**
 * The first heartbeat opens resident-health.sqlite, which creates the file, and restricts it
 * before it creates the tables. This stops the first one there, as a kill at that moment does, so
 * the file stays as another process reads it in exactly that window.
 */
const STOPPED = "the first heartbeat stopped before it created its tables";
const gate = vi.hoisted(() => ({ stopNext: false }));

vi.mock("@lervo/sqlite-connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/sqlite-connection")>();
  return {
    ...actual,
    restrictSqliteFileToOwner: (path: string) => {
      if (gate.stopNext) {
        gate.stopNext = false;
        throw new Error(STOPPED);
      }
      actual.restrictSqliteFileToOwner(path);
    },
  };
});

const { recordKnowledgeResidentHealth, inspectKnowledgeResidentHealth } =
  await import("../src/resident-health.js");

it("reads no resident while a checkout's first heartbeat has opened the store but not created its tables (pli_6ebfac7a)", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-resident-health-first-"));
  const heartbeat = () =>
    recordKnowledgeResidentHealth({ repositoryRoot: root, workerId: "first", state: "running" });
  try {
    gate.stopNext = true;
    await expect(heartbeat()).rejects.toThrow(STOPPED);
    expect(await inspectKnowledgeResidentHealth(root)).toEqual({
      status: "not_running",
      state: null,
      heartbeatAt: null,
      reason: "knowledge_resident_absent",
    });
    await heartbeat();
    expect(await inspectKnowledgeResidentHealth(root)).toMatchObject({
      status: "healthy",
      state: "running",
    });
  } finally {
    gate.stopNext = false;
    await rm(root, { recursive: true, force: true });
  }
});
