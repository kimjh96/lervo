// A process that ends in the middle of an agent change leaves the files as they were at that moment.
// Each case takes them at one moment, lets the change finish, and puts them back.
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  changeAgentDisplayName,
  changeAgentStatus,
  listAgents,
  recordAgentOrigins,
  registerAgent,
  type WorkforceAgent,
  type WorkforceEvent,
  type WorkforceEventRecorder,
} from "../src/index.js";
import { readAgentRegistryState } from "../src/agent-registry.js";

let root: string;
let agent: WorkforceAgent;
let registryPath: string;
let notePath: string;
/** What the event store holds: an event it already has under its identity adds nothing. */
let stored: WorkforceEvent[];

const record = (event: WorkforceEvent) => {
  if (!stored.some(({ identity }) => identity !== undefined && identity === event.identity))
    stored.push(event);
};
const names = () => stored.map(({ payload }) => payload.displayName);
const textOf = (path: string) =>
  readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
const put = (path: string, text: string | null) =>
  text === null ? rm(path, { force: true }) : writeFile(path, text, { mode: 0o600 });

async function rename(displayName: string, recordEvent: WorkforceEventRecorder | null = record) {
  const now = (await listAgents(root)).find(({ agentId }) => agentId === agent.agentId)!;
  return changeAgentDisplayName({
    repositoryRoot: root,
    agentId: agent.agentId,
    expectedRevision: now.revision,
    displayName,
    ...(recordEvent === null ? {} : { recordEvent }),
  });
}

/** Renames the agent and leaves the files and the store as a process that ended at `moment` does. */
async function renameEndingAt(
  displayName: string,
  moment: "before the change" | "before its event" | "after its event",
) {
  const unchanged = await textOf(registryPath);
  let note: string | null = null;
  let changed: string | null = null;
  await rename(displayName, async (event) => {
    note = await textOf(notePath);
    changed = await textOf(registryPath);
    if (moment === "after its event") record(event);
  });
  expect(note).not.toBeNull();
  expect(await textOf(notePath)).toBeNull();
  await put(registryPath, moment === "before the change" ? unchanged : changed);
  await put(notePath, note);
}

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-owed-agent-event-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_owed_agent_event" }));
  agent = await registerAgent({ repositoryRoot: root, roleId: "developer", displayName: "First" });
  registryPath = (await readAgentRegistryState(root)).path;
  notePath = resolve(dirname(registryPath), "agents.owed-event.json");
  stored = [];
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("an agent change whose process ended midway (ADR-1189)", () => {
  it("has its event recorded by the next change, before that change's own", async () => {
    await renameEndingAt("Second", "before its event");
    expect(names()).toEqual([]);
    await rename("Third");
    expect(names()).toEqual(["Second", "Third"]);
    expect(await textOf(notePath)).toBeNull();
  });

  it("records nothing twice when only the note was left", async () => {
    await renameEndingAt("Second", "after its event");
    await rename("Third");
    expect(names()).toEqual(["Second", "Third"]);
  });

  it("records nothing for a change that never reached the registry", async () => {
    await renameEndingAt("Second", "before the change");
    await rename("Third");
    expect(names()).toEqual(["Third"]);
  });

  it("stays owed through a change that has no recorder", async () => {
    await renameEndingAt("Second", "before its event");
    await rename("Third", null);
    await recordAgentOrigins({ repositoryRoot: root, origins: new Map([[agent.agentId, "team"]]) });
    expect(names()).toEqual([]);
    await rename("Fourth");
    expect(names()).toEqual(["Second", "Fourth"]);
  });

  it("is not handed to a recorder that takes only its own event", async () => {
    await renameEndingAt("Second", "before its event");
    const own: string[] = [];
    await registerAgent({
      repositoryRoot: root,
      roleId: "developer",
      eventRecording: "caller_receipt",
      recordEvent: (event) => void own.push(event.type, String(event.identity)),
    });
    expect(own).toEqual(["agent.registered", "undefined"]);
    await rename("Third");
    expect(names()).toEqual(["Second", "Third"]);
  });

  it("changes nothing while the owed event cannot be recorded, and keeps it owed", async () => {
    await renameEndingAt("Second", "before its event");
    const before = await textOf(registryPath);
    const refuses = () => {
      throw new Error("the store is closed");
    };
    await expect(rename("Third", refuses)).rejects.toMatchObject({
      code: "workforce_write_failed",
      message: expect.stringContaining("agent.identity.changed event of an earlier change"),
    });
    expect(await textOf(registryPath)).toBe(before);
    await rename("Third");
    expect(names()).toEqual(["Second", "Third"]);
  });

  it("says once, with a code, when another version changed the agents meanwhile", async () => {
    await renameEndingAt("Second", "before its event");
    await writeFile(registryPath, `${await textOf(registryPath)}\n`);
    await expect(rename("Third")).rejects.toMatchObject({
      code: "agent_event_unknown",
      message: expect.stringContaining("agent.identity.changed at "),
    });
    expect(names()).toEqual([]);
    await rename("Third");
    expect(names()).toEqual(["Third"]);
  });

  it.each(["{", "{}", '{"schemaVersion":1,"kind":"lervo_owed_agent_event"}'])(
    "says once that a note does not read: %s",
    async (note) => {
      await put(notePath, note);
      await expect(rename("Second")).rejects.toMatchObject({ code: "agent_event_unknown" });
      await rename("Second");
      expect(names()).toEqual(["Second"]);
    },
  );
});

describe("an agent change that goes through (ADR-1189)", () => {
  it("restores the agents when its event fails, and owes nothing for it", async () => {
    const before = await textOf(registryPath);
    await expect(
      rename("Second", () => {
        throw new Error("the store is closed");
      }),
    ).rejects.toMatchObject({ code: "workforce_write_failed" });
    expect(await textOf(registryPath)).toBe(before);
    await rename("Third");
    expect(names()).toEqual(["Third"]);
  });

  it("keeps the note private, and it holds only the event that is recorded", async () => {
    let mode = 0;
    let note = "";
    await changeAgentStatus({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: agent.revision,
      status: "suspended",
      recordEvent: async (event) => {
        mode = (await stat(notePath)).mode & 0o777;
        note = (await textOf(notePath))!;
        record(event);
      },
    });
    expect(mode).toBe(0o600);
    expect(JSON.parse(note)).toMatchObject({ event: stored[0], applied: false });
    expect(stored[0]!.identity).toMatch(/^[a-f0-9]{32}$/u);
  });
});
