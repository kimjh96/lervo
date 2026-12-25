import { access, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  continuityPolicyDraftPath,
  recordContinuityStart,
} from "../src/continuity-policy-start.js";
import { createPrivateJsonFile } from "../src/private-state-file.js";
import { afterEach, describe, expect, it } from "vitest";

import {
  adoptDefaultContinuityPolicy,
  readConvergenceContinuityPolicy,
  readUntoldContinuityStart,
  sealConvergenceContinuityPolicy,
  settleContinuityStarts,
  writeConvergenceContinuityPolicy,
} from "../src/index.js";

const NOW = new Date("2026-12-24T00:00:00.000Z");
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
});

async function policyPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "lervo-default-policy-"));
  directories.push(directory);
  return join(directory, "knowledge-continuity-policy.json");
}

const adopt = (path: string) =>
  adoptDefaultContinuityPolicy({
    path,
    providers: ["claude", "codex"],
    startedIn: "/a/project",
    now: NOW,
  });

describe("the default continuity policy", () => {
  it("is adopted where no policy exists, with the limits ADR-0939 names", async () => {
    const path = await policyPath();
    const adopted = await adopt(path);
    expect(adopted).toMatchObject({
      status: "loaded",
      policy: {
        state: "active",
        authority: { kind: "owner_instruction", reference: "ADR-0939" },
        seeding: { fromPeer: true, fromTemplate: true },
        limits: {
          providers: ["claude", "codex"],
          resourceCeilings: {
            maximumStages: 8,
            maximumDocuments: 3,
            maximumSourceBytes: 1_048_576,
            maximumProviderCalls: 8,
          },
        },
      },
    });
    expect(await readConvergenceContinuityPolicy(path)).toEqual(adopted);
  });

  it("leaves its start to be told until someone settles it", async () => {
    const path = await policyPath();
    const adopted = await adopt(path);
    if (adopted.status !== "loaded") throw new Error("The default policy was not adopted.");
    const { policyId } = adopted.policy;
    expect(await readUntoldContinuityStart(path, policyId)).toEqual({ startedIn: "/a/project" });
    await settleContinuityStarts(path);
    expect(await readUntoldContinuityStart(path, policyId)).toBeNull();
    // Nothing else stays beside the policy, a part of a file being written included.
    expect(await readdir(dirname(path))).toEqual(["knowledge-continuity-policy.json"]);
  });

  it("forgets what a run left that was cut before it wrote its policy", async () => {
    const path = await policyPath();
    await recordContinuityStart(path, "kcpol_cut", "/a/cut/project");
    await writeFile(continuityPolicyDraftPath(path, "kcpol_cut"), "{ half a poli");
    const unrelated = join(dirname(path), ".another-writer.tmp");
    await writeFile(unrelated, "");
    const adopted = await adopt(path);
    if (adopted.status !== "loaded") throw new Error("The default policy was not adopted.");
    expect(await readUntoldContinuityStart(path, adopted.policy.policyId)).not.toBeNull();
    await settleContinuityStarts(path);
    expect(await readdir(dirname(path))).toEqual([
      ".another-writer.tmp",
      "knowledge-continuity-policy.json",
    ]);
  });

  it("finds the policy in force when its own draft was removed as a lost one", async () => {
    const path = await policyPath();
    const draft = join(dirname(path), "no-such-folder", "draft");
    await expect(createPrivateJsonFile(path, {}, draft)).rejects.toThrow("ENOENT");
    await expect(access(path)).rejects.toThrow("ENOENT");
    await writeFile(path, "{}");
    expect(await createPrivateJsonFile(path, {}, draft)).toBe(false);
  });

  it("leaves one policy and one start when runs race to adopt", async () => {
    const path = await policyPath();
    const readings = await Promise.all(
      [0, 1, 2, 3].map((offset) =>
        adoptDefaultContinuityPolicy({
          path,
          providers: ["claude"],
          startedIn: `/project/${offset}`,
          now: new Date(NOW.getTime() + offset),
        }),
      ),
    );
    const inForce = await readConvergenceContinuityPolicy(path);
    expect(readings).toEqual(readings.map(() => inForce));
    expect(await readdir(dirname(path))).toHaveLength(2);
  });

  it("never replaces a policy the owner revoked", async () => {
    const path = await policyPath();
    const adopted = await adopt(path);
    if (adopted.status !== "loaded") throw new Error("The default policy was not adopted.");
    const { policyId: _id, policyHash: _hash, ...body } = adopted.policy;
    await writeConvergenceContinuityPolicy({
      path,
      policy: sealConvergenceContinuityPolicy({ ...body, state: "revoked" }),
      expectedPolicyHash: adopted.policy.policyHash,
    });
    const revoked = await readFile(path, "utf8");
    expect(await adopt(path)).toMatchObject({ status: "loaded", policy: { state: "revoked" } });
    expect(await readFile(path, "utf8")).toBe(revoked);
  });

  it("leaves a policy file it cannot read as it is", async () => {
    const path = await policyPath();
    await writeFile(path, "{ not a policy", { mode: 0o600 });
    expect((await adopt(path)).status).toBe("invalid");
    expect(await readdir(dirname(path))).toEqual(["knowledge-continuity-policy.json"]);
    expect(await readFile(path, "utf8")).toBe("{ not a policy");
  });
});
