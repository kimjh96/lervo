// The move's own read of the launch records (ADR-0700): it names who wrote each old record by its
// session, so it keeps the records of a session another one continues (ADR-0821).
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  hostedLaunchRecordsPath,
  recordHostedLaunch,
  type HostedLaunchRecord,
} from "../src/hosted-launch-records.js";
import { workMovePorts } from "../src/work-move-resident.js";

let environment: NodeJS.ProcessEnv = {};
beforeEach(async () => {
  environment = {
    LERVO_USER_STATE_DIRECTORY: await mkdtemp(resolve(tmpdir(), "lervo-work-move-resident-")),
  };
});
afterEach(async () => {
  await rm(environment.LERVO_USER_STATE_DIRECTORY!, { recursive: true, force: true });
});

const own = (index: number, sessionId: string): HostedLaunchRecord => ({
  schemaVersion: 1,
  workspaceId: `wsp_${"7".repeat(24)}`,
  sessionId,
  provider: "claude",
  projectId: "prj_0123456789abcdef",
  branch: `lervo/work-${index}`,
  conversationMode: "native",
  argumentDigest: `sha256:${"a".repeat(64)}`,
  settingsDigest: null,
  mcpConfigDigest: null,
  preparedAt: new Date(index * 1000).toISOString(),
  agentId: `agt_${"a".repeat(24)}`,
});

async function records(contents: string): Promise<void> {
  const path = hostedLaunchRecordsPath(environment);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents, { mode: 0o600 });
}

describe("the launch records the move of old work records reads", () => {
  it("keeps a continued session's records, from a pair Lervo 0.102.9 left", async () => {
    await records(
      JSON.stringify({
        schemaVersion: 1,
        records: [own(1, "mira-long"), { ...own(2, "mira-rotated"), continues: "mira-long" }],
      }),
    );
    const launches = await workMovePorts(environment).launches();
    expect(launches.map((record) => record.sessionId)).toEqual(["mira-long", "mira-rotated"]);
  });

  it("still reads them after a launch of another session is written", async () => {
    await records(
      JSON.stringify({
        schemaVersion: 1,
        records: [own(1, "mira-long"), { ...own(2, "mira-rotated"), continues: "mira-long" }],
      }),
    );
    await recordHostedLaunch(hostedLaunchRecordsPath(environment), {
      ...own(3, "other-session"),
      workspaceId: `wsp_${"8".repeat(24)}`,
    });
    const launches = await workMovePorts(environment).launches();
    expect(launches.map((record) => record.sessionId)).toEqual([
      "mira-long",
      "mira-rotated",
      "other-session",
    ]);
  });

  it("keeps a continued session's records when the record that continues it is written", async () => {
    await records(JSON.stringify({ schemaVersion: 1, records: [own(1, "mira-long")] }));
    await recordHostedLaunch(hostedLaunchRecordsPath(environment), {
      ...own(2, "mira-rotated"),
      continues: "mira-long",
    });
    const launches = await workMovePorts(environment).launches();
    expect(launches.map((record) => record.sessionId)).toEqual(["mira-long", "mira-rotated"]);
  });

  it("still reads them after the launch that continues the session no longer names it", async () => {
    await records(JSON.stringify({ schemaVersion: 1, records: [own(1, "mira-long")] }));
    const path = hostedLaunchRecordsPath(environment);
    await recordHostedLaunch(path, { ...own(2, "mira-rotated"), continues: "mira-long" });
    // The rested launch that removes the continued transcript drops `continues`.
    await recordHostedLaunch(path, own(3, "mira-rotated"));
    const launches = await workMovePorts(environment).launches();
    expect(launches.map((record) => record.sessionId)).toEqual(["mira-long", "mira-rotated"]);
  });

  it("is empty without a file, and a failure when the file does not read", async () => {
    expect(await workMovePorts(environment).launches()).toEqual([]);
    await records("{ not json");
    await expect(workMovePorts(environment).launches()).rejects.toThrow(
      "The hosted launch records could not be read.",
    );
  });
});
