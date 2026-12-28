import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { eventWriterTooOldMessages } from "@lervo/event-contract";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  resolveRepositoryPreflight,
  revokeRepositoryMandate,
} from "../src/mandate-installation.js";
import { supervisionId } from "./mandate-installation.fixture.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A repository whose event writer was never activated past its first version. */
async function newRepository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-mandate-writer-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_mandate_writer" }));
  return root;
}

describe("a mandate action on a writer too old for it", () => {
  const input = { supervisionId, workstreamId: "wst_none", reviewerId: "user.founder" };

  it("refuses to resolve a preflight in that action's words", async () => {
    await expect(
      resolveRepositoryPreflight({
        ...input,
        root: await newRepository(),
        blockedEventId: "evt_1",
      }),
    ).rejects.toThrow(eventWriterTooOldMessages.preflightResolution);
  });

  it("refuses to revoke a mandate in that action's words", async () => {
    await expect(
      revokeRepositoryMandate({
        ...input,
        root: await newRepository(),
        mandateHash: "sha256:none",
        installationEventId: "evt_1",
      }),
    ).rejects.toThrow(eventWriterTooOldMessages.mandateRevocation);
  });
});
