import type { ProcessObservation } from "@lervo/node-work-admission";
import { mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { cliResidentAttentionItems } from "../src/cli-resident-attention.js";
import { inspectCliResidents, observeCliResidents } from "../src/cli-resident-inspection.js";
import {
  asCliResident,
  MAXIMUM_CLI_RESIDENT_RECORDS,
  recordCliResident,
  type CliResidentKind,
} from "../src/cli-resident-record.js";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";
import { cliResidentLines, withCliResidentText } from "../src/upgrade-cli-residents.js";

const identity = (seed: string) => `proc_darwin:sha256:${seed.repeat(64).slice(0, 64)}`;
const startedAt = new Date("2026-11-29T10:33:00.000Z");
const now = new Date("2026-11-29T12:33:00.000Z");

let directory: string;
let processes: Map<number, ProcessObservation>;
const observeProcess = (pid: number): ProcessObservation =>
  processes.get(pid) ?? { status: "absent" };

beforeEach(async () => {
  directory = join(await mkdtemp(join(tmpdir(), "lervo-cli-residents-")), "cli-residents");
  processes = new Map();
});

afterEach(async () => {
  await rm(join(directory, ".."), { recursive: true, force: true });
});

async function record(
  resident: CliResidentKind,
  processId: number,
  version: string,
  seed = "a",
): Promise<() => Promise<void>> {
  processes.set(processId, { status: "present", identity: identity(seed) });
  return recordCliResident(resident, {
    directory,
    processId,
    observeProcess,
    installDirectory: async () => `/home/owner/.local/share/lervo/cli/installs/lervo-${version}`,
    version: () => version,
    now: () => startedAt,
  });
}

const inspect = (installed: string | null = "0.74.0") =>
  inspectCliResidents({ directory, observeProcess, installedVersion: async () => installed, now });

describe("CLI resident records", () => {
  it("names each live resident that runs another version than the installed CLI", async () => {
    await record("application_serve", 82551, "0.72.0");
    await record("knowledge_host_worker", 82600, "0.74.0", "b");
    const inspection = await inspect();
    expect(inspection).toEqual({
      status: "observed",
      installedVersion: "0.74.0",
      unknownCount: 0,
      stale: [
        {
          resident: "application_serve",
          processId: 82551,
          runningVersion: "0.72.0",
          installedVersion: "0.74.0",
          startedAt: startedAt.toISOString(),
          ageSeconds: 7200,
        },
      ],
    });
    const [item] = cliResidentAttentionItems(inspection);
    expect(item).toMatchObject({
      kind: "cli_resident_stale",
      itemId: "cli_resident_stale_82551",
      requiresUserAction: true,
      blocking: false,
    });
    expect(item?.instruction).toContain(
      "lervo application serve (pid 82551) runs lervo 0.72.0; lervo 0.74.0 is installed",
    );
    expect(item?.instruction).toContain(
      "It runs under the Lervo app's session host, which keeps running after the app quits. Pick a moment when no agent is working, then press Restart in the Lervo window's session host notice, or end the lervo-session-host process and reopen the Lervo app; working agents' turns stop, and each conversation continues when you open it. Lervo never stops it.",
    );
    const report = createOperatingAttentionReport({
      projectId: "prj_test",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [] },
      knowledgeLifecycle: { coverage: "complete", issues: [] },
      cliResidents: inspection,
      observedAt: now,
    });
    expect(report.items).toEqual([
      expect.objectContaining({
        kind: "cli_resident_stale",
        attribution: expect.objectContaining({
          actor: "owner",
          consequence: "owner_process",
          recommendation: "Restart lervo application serve (pid 82551) when you choose",
        }),
      }),
    ]);
    expect(cliResidentLines(inspection)).toEqual([
      "resident: lervo application serve (pid 82551) runs lervo 0.72.0; lervo 0.74.0 is installed; restart it when you choose (lervo application attention)",
    ]);
  });

  it("names a resident newer than the installed CLI after a rollback without calling it older", async () => {
    await record("application_serve", 82551, "0.75.0");
    const inspection = await inspect("0.74.0");
    expect(inspection.stale).toEqual([
      expect.objectContaining({ runningVersion: "0.75.0", installedVersion: "0.74.0" }),
    ]);
    const [item] = cliResidentAttentionItems(inspection);
    expect(item?.instruction).toContain(
      "lervo application serve (pid 82551) runs lervo 0.75.0; lervo 0.74.0 is installed. It keeps the code it loaded until it restarts.",
    );
    expect(item?.instruction).not.toMatch(/older/u);
  });

  it("holds only the bounded identity fields, privately", async () => {
    await record("application_serve", 82551, "0.72.0");
    const path = join(directory, "82551.json");
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      schemaVersion: 1,
      resident: "application_serve",
      processId: 82551,
      processIdentity: identity("a"),
      cliVersion: "0.72.0",
      installDirectory: "/home/owner/.local/share/lervo/cli/installs/lervo-0.72.0",
      startedAt: startedAt.toISOString(),
    });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
  });

  it("ignores a resident that ended and a pid another process reused", async () => {
    await record("application_serve", 82551, "0.72.0");
    await record("knowledge_worker", 82552, "0.72.0");
    processes.delete(82551);
    processes.set(82552, { status: "present", identity: identity("f") });
    expect((await inspect()).stale).toEqual([]);
  });

  it("counts unreadable records and unobservable processes as unknown, never current", async () => {
    await record("application_serve", 82551, "0.72.0");
    await writeFile(join(directory, "82553.json"), "{not json");
    processes.set(82553, { status: "present", identity: identity("c") });
    processes.set(82551, { status: "unknown" });
    expect(await inspect()).toMatchObject({ stale: [], unknownCount: 2 });
    // No installed version: no resident is judged, and each live one is unknown.
    processes.set(82551, { status: "present", identity: identity("a") });
    expect(await inspect(null)).toMatchObject({
      installedVersion: null,
      stale: [],
      unknownCount: 2,
    });
    expect(cliResidentLines(await inspect(null))).toEqual([
      "residents: 2 unknown; the installed CLI version could not be read",
    ]);
  });

  it("reports an unsafe directory as unavailable", async () => {
    await record("application_serve", 82551, "0.72.0");
    await rm(directory, { recursive: true });
    await symlink(join(directory, ".."), directory);
    const observation = await observeCliResidents({ directory, observeProcess });
    expect(observation).toEqual({ status: "unavailable" });
    expect(cliResidentAttentionItems(observation)).toEqual([]);
    expect(withCliResidentText("Repository upgrade: current\n", observation)).toBe(
      "Repository upgrade: current\nresidents: unknown; the resident records could not be read\n",
    );
  });

  it("removes its record when the resident ends and prunes records of ended processes", async () => {
    const release = await record("application_serve", 82551, "0.72.0");
    await record("knowledge_worker", 82552, "0.73.0");
    processes.delete(82552);
    await record("host_follow", 82554, "0.74.0");
    expect((await readdir(directory)).sort()).toEqual(["82551.json", "82554.json"]);
    await release();
    expect(await readdir(directory)).toEqual(["82554.json"]);
  });

  it("starts unrecorded once the directory holds the bound of live records", async () => {
    for (let pid = 1000; pid < 1000 + MAXIMUM_CLI_RESIDENT_RECORDS; pid += 1)
      await record("knowledge_worker", pid, "0.74.0");
    await record("application_serve", 82551, "0.72.0");
    expect(await readdir(directory)).toHaveLength(MAXIMUM_CLI_RESIDENT_RECORDS);
    expect((await inspect()).stale).toEqual([]);
  });

  it("writes nothing outside a built CLI and never stops a resident from running", async () => {
    let ran = false;
    await expect(
      asCliResident(
        "application_serve",
        async () => {
          ran = true;
          return 0;
        },
        { directory, installDirectory: async () => null },
      ),
    ).resolves.toBe(0);
    expect(ran).toBe(true);
    await expect(readdir(directory)).rejects.toThrow();
    // A record that cannot be written leaves the resident unknown and running.
    await writeFile(join(directory, "..", "blocker"), "");
    await expect(
      asCliResident("application_serve", async () => 7, {
        directory: join(directory, "..", "blocker", "cli-residents"),
        processId: 82551,
        observeProcess: () => ({ status: "present", identity: identity("a") }),
        installDirectory: async () => "/opt/lervo",
        version: () => "0.74.0",
      }),
    ).resolves.toBe(7);
  });
});
