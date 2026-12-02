import { readFile, rm, writeFile } from "node:fs/promises";

import { openProjectStorage } from "@lervo/project-storage";
import { describe, expect, it } from "vitest";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import { attentionLervoDebt } from "../src/repository-health-lervo-debt.js";
import { repository, useCommitmentFixture } from "./agent-commitment-fixture.js";

useCommitmentFixture();

async function projectIdOf(root: string): Promise<string> {
  const storage = await openProjectStorage(root);
  try {
    return storage.manifest.projectId;
  } finally {
    await storage.close();
  }
}

const launch = (projectId: string, agentId?: string) =>
  recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"e".repeat(24)}`,
    sessionId: "0f8a2c1e-9b7d-4e3f-8a6b-0123456789ab",
    provider: "claude",
    projectId,
    branch: "lervo/test",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    ...(agentId === undefined ? {} : { agentId }),
  });

const inactive = async (root: string) =>
  (await inspectOperatingAttention({ repositoryRoot: root })).items.filter(
    (item) => item.kind === "agent_memory_inactive",
  );

describe("a repository that keeps no agent memory (ADR-0693)", () => {
  it("is named below schema 21 once an agent has worked there, as Lervo debt", async () => {
    const { root, juno } = await repository(20);
    await rm(hostedLaunchRecordsPath(), { force: true });
    // No agent, another project's agent, or a conversation without one: no memory is lost here.
    expect(await inactive(root)).toEqual([]);
    await launch("prj_0000000000000000", juno);
    await launch(await projectIdOf(root));
    expect(await inactive(root)).toEqual([]);
    await launch(await projectIdOf(root), juno);
    const items = await inactive(root);
    expect(items).toMatchObject([
      {
        selectedSchemaVersion: 20,
        requiredSchemaVersion: 21,
        agents: "recorded",
        requiresUserAction: false,
        blocking: false,
        attribution: { actor: "repository upgrade", inspectCommand: "lervo upgrade" },
      },
    ]);
    expect(items[0]!.instruction).toContain("New agent memory is not kept in this repository");
    expect(items[0]!.instruction).toContain("lervo upgrade raises the schema, or says why");
    // The agents' health lines count it.
    expect(attentionLervoDebt(items[0]!)).toMatchObject({ source: "agent_memory_inactive" });
  }, 30_000);

  it("is named when launch records that do not read cannot rule an agent out", async () => {
    const { root } = await repository(20);
    for (const bytes of ["{ not json", "null", "{}"]) {
      await writeFile(hostedLaunchRecordsPath(), bytes);
      expect(await inactive(root)).toMatchObject([{ agents: "records_unreadable" }]);
    }
  }, 30_000);

  it("is named when one launch record does not read, whatever the others say", async () => {
    const { root } = await repository(20);
    await rm(hostedLaunchRecordsPath(), { force: true });
    const projectId = await projectIdOf(root);
    await launch(projectId);
    const path = hostedLaunchRecordsPath();
    const file = JSON.parse(await readFile(path, "utf8")) as { records: object[] };
    const [record] = file.records;
    const write = (records: readonly unknown[]) =>
      writeFile(path, JSON.stringify({ ...file, records }));
    const damaged = [
      null,
      {},
      { ...record, projectId: 7 },
      { ...record, schemaVersion: 2 },
      { ...record, agentId: 7 },
    ];
    for (const entry of damaged) {
      await write([record, entry]);
      expect(await inactive(root)).toMatchObject([{ agents: "records_unreadable" }]);
    }
    await write([record]);
    expect(await inactive(root)).toEqual([]);
  }, 30_000);

  it("is not named at schema 21", async () => {
    const { root, juno } = await repository(21);
    await launch(await projectIdOf(root), juno);
    expect(await inactive(root)).toEqual([]);
  }, 30_000);
});
