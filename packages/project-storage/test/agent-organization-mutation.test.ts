import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, expect, it } from "vitest";

import { mutateAgentOrganization, resolveRepositoryCoordinationHome } from "../src/index.js";

const HOUR_MS = 3_600_000;
let root = "";
let path = "";

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-organization-lock-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_0123456789abcdef" }));
  const { locks } = await resolveRepositoryCoordinationHome(root);
  mkdirSync(locks, { recursive: true, mode: 0o700 });
  path = resolve(locks, "agent-organization.lock");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const leave = (fields: Record<string, unknown>) =>
  writeFileSync(
    path,
    `${JSON.stringify({ schemaVersion: 1, pid: process.pid, hostname: hostname(), createdAt: new Date(Date.now() - HOUR_MS).toISOString(), ...fields })}\n`,
    { mode: 0o600 },
  );
const changes = async () => {
  await expect(mutateAgentOrganization(root, async () => "changed")).resolves.toBe("changed");
  expect(existsSync(path)).toBe(false);
};
const refused = async (code: string, hasRemedy = false) => {
  const before = readFileSync(path, "utf8");
  let ran = false;
  const failure = await mutateAgentOrganization(root, async () => {
    ran = true;
  }).then(
    () => null,
    (error: unknown) => error as Error,
  );
  expect(failure).toMatchObject({
    name: "ProjectStorageError",
    code,
    remedy: hasRemedy ? failure!.message : undefined,
  });
  expect(ran).toBe(false);
  expect(readFileSync(path, "utf8")).toBe(before);
  return failure!.message;
};

it("takes over the lock of an earlier version whose process has ended", async () => {
  leave({ pid: spawnSync(process.execPath, ["-e", ""]).pid });
  await changes();
});

it("leaves a young lock with its holder", async () => {
  leave({ createdAt: new Date().toISOString() });
  await refused("coordination_busy");
});

it("reports an old lock whose process still runs, with its holder and the next step", async () => {
  leave({});
  const message = await refused("coordination_lock_left", true);
  expect(message).toContain(`held by process ${process.pid}`);
  expect(message).toContain(`remove ${path} and try again`);
});

it("lets the lock go when the change fails", async () => {
  await expect(
    mutateAgentOrganization(root, async () => {
      throw new Error("the change failed");
    }),
  ).rejects.toThrow("the change failed");
  await changes();
});

it("runs one change at a time, and names the wait", async () => {
  await mutateAgentOrganization(root, async () => {
    await expect(mutateAgentOrganization(root, async () => undefined)).rejects.toMatchObject({
      code: "coordination_busy",
    });
  });
  await changes();
});
