import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { inspectConvergenceContinuity } from "../src/continuity-inspection.js";
import {
  convergenceContinuityPolicyHash,
  type ConvergenceContinuityPolicyBody,
} from "../src/continuity-policy.js";
import { DEFAULT_CONTINUITY_CEILINGS } from "../src/default-continuity-policy.js";
import {
  inspectKnowledgeResidentHealth,
  recordKnowledgeResidentHealth,
  RESIDENT_HEALTH_PATH,
  residentHealthFailure,
} from "../src/resident-health.js";

let root: string;
let policyPath: string;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-resident-health-unread-"));
  policyPath = resolve(root, "policy.json");
  const now = Date.now();
  const policy: ConvergenceContinuityPolicyBody = {
    schemaVersion: 1,
    policyId: `kcpol_${"a".repeat(24)}`,
    state: "active",
    authority: { kind: "owner_installed", reference: null },
    issuedAt: new Date(now).toISOString(),
    horizonAt: new Date(now + 90 * 24 * 60 * 60_000).toISOString(),
    renewal: { termDays: 30, windowHours: 48, attentionLeadHours: 72 },
    seeding: { fromPeer: false, fromTemplate: false },
    limits: { providers: ["claude"], resourceCeilings: { ...DEFAULT_CONTINUITY_CEILINGS } },
    template: null,
  };
  await writeFile(
    policyPath,
    JSON.stringify({ ...policy, policyHash: convergenceContinuityPolicyHash(policy) }),
    { mode: 0o600 },
  );
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const residentFindings = async () =>
  (
    await inspectConvergenceContinuity({
      repositoryRoot: root,
      policyPath,
      residentHost: { kind: "host_absent" },
    })
  ).findings.filter((finding) => finding.code.startsWith("resident_"));

it("tells a damaged record of the residents from an absent one", async () => {
  expect((await residentFindings()).map((finding) => finding.code)).toEqual([
    "resident_not_running",
  ]);
  const health = resolve(root, RESIDENT_HEALTH_PATH);
  await mkdir(dirname(health), { recursive: true, mode: 0o700 });
  await writeFile(health, "not a database at all ".repeat(400), { mode: 0o600 });
  expect(await residentFindings()).toEqual([
    { code: "resident_health_unread", severity: "attention", detail: "SQLITE_NOTADB" },
  ]);
});

it("reads again once a damaged record is moved away and a resident writes", async () => {
  const health = resolve(root, RESIDENT_HEALTH_PATH);
  await mkdir(dirname(health), { recursive: true, mode: 0o700 });
  await writeFile(health, "not a database at all ".repeat(400), { mode: 0o600 });
  const write = () =>
    recordKnowledgeResidentHealth({ repositoryRoot: root, workerId: "w", state: "idle" });
  await expect(write()).rejects.toThrow();
  await rename(health, resolve(root, "damaged.sqlite"));
  await write();
  expect((await inspectKnowledgeResidentHealth(root)).state).toBe("idle");
});

it("names a failed read by a code alone, never by its words or a path", () => {
  const denied = Object.assign(new Error("EACCES: permission denied, open '/private/place'"), {
    code: "EACCES",
  });
  expect(residentHealthFailure(denied)).toBe("EACCES");
  for (const other of [new Error("/private/place"), { code: "/private/place" }, null])
    expect(residentHealthFailure(other)).toBe("resident_health_read_failed");
});
