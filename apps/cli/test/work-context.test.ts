import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { readWorkContext } from "../src/work-context.js";

let state = "";
const session = "0f8a2c1e-9b7d-4e3f-8a6b-0000000000aa";
beforeEach(async () => {
  state = await mkdtemp(resolve(tmpdir(), "lervo-work-context-"));
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(state, { recursive: true, force: true });
});

const launch = (agentId?: string) =>
  recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"d".repeat(24)}`,
    sessionId: session,
    provider: "claude",
    projectId: "prj_workcontext001",
    branch: "lervo/work",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    ...(agentId === undefined ? {} : { agentId }),
  });

describe("the conversation of a session (ADR-0700)", () => {
  it("is none where there are no launch records, no agent, or no such project", async () => {
    expect(await readWorkContext(session)).toBeNull();
    await launch();
    expect(await readWorkContext(session)).toBeNull();
    await launch(`agt_${"a".repeat(24)}`);
    expect(await readWorkContext(session)).toBeNull();
  });

  it("is a failure, and never none, when the launch records cannot be read", async () => {
    await writeFile(hostedLaunchRecordsPath(), "{ not json", { mode: 0o600 });
    await expect(readWorkContext(session)).rejects.toMatchObject({
      code: "conversation_unreadable",
    });
  });

  it("is a failure when the list of repositories cannot be read", async () => {
    await launch(`agt_${"a".repeat(24)}`);
    await writeFile(resolve(state, "repositories.json"), "{ not json", { mode: 0o600 });
    await expect(readWorkContext(session)).rejects.toThrow();
  });

  it("is none for a session another one continues, from a pair Lervo 0.102.9 left", async () => {
    const rotated = "0f8a2c1e-9b7d-4e3f-8a6b-0000000000bb";
    await launch(`agt_${"a".repeat(24)}`);
    const path = hostedLaunchRecordsPath();
    const { records } = JSON.parse(await readFile(path, "utf8")) as { records: object[] };
    // Lervo 0.102.9 and earlier appended the rotated record and kept the one it continues (ADR-0821).
    const continuing = { ...records[0], sessionId: rotated, continues: session };
    await writeFile(path, JSON.stringify({ schemaVersion: 1, records: [...records, continuing] }), {
      mode: 0o600,
    });
    // A session the records name reads the list of repositories, and here that list fails.
    await writeFile(resolve(state, "repositories.json"), "{ not json", { mode: 0o600 });

    expect(await readWorkContext(session)).toBeNull();
    await expect(readWorkContext(rotated)).rejects.toThrow();
  });
});
