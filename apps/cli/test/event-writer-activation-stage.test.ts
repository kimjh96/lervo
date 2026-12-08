import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { readableEventSchemaVersions } from "@lervo/event-contract";
import { applyInitPlan, createInitPlan, inspectEventWriterCoordinate } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  activateLocalEventWriter,
  applyEventWriterStage,
  inspectEventWriterStage,
  type EventWriterStagePorts,
  defaultEventWriterStagePorts,
  TARGET_EVENT_SCHEMA_VERSION,
} from "../src/event-writer-activation-stage.js";
import { collectEventReaderActivationEvidence } from "../src/event-reader-inventory.js";
import { EventReaderInventoryError } from "../src/event-reader-inventory.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-event-writer-stage-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_event_writer_stage" }));
  const storage = await openProjectStorage(root);
  try {
    storage.events.append({
      eventId: "evt_writer_stage_history",
      projectId: "prj_event_writer_stage",
      runId: "run_writer_stage_history",
      sessionId: "ses_writer_stage_history",
      type: "run.requested",
      occurredAt: "2026-10-06T00:00:00.000Z",
      actor: { kind: "user" },
      schemaVersion: 1,
      policyVersion: `sha256:${"a".repeat(64)}`,
      payload: { requestDigest: `sha256:${"b".repeat(64)}`, role: "developer", risk: "low" },
    });
  } finally {
    await storage.close();
  }
  return root;
}

function ports(overrides: Partial<EventWriterStagePorts> = {}): EventWriterStagePorts {
  return {
    collectEvidence: (input) => collectEventReaderActivationEvidence(input),
    hookReader: async () => "current",
    now: () => new Date("2026-10-06T00:00:00.000Z"),
    ...overrides,
  };
}

describe("event writer activation stage", () => {
  it("converges on the newest schema this release reads, so new readers raise the target", () => {
    // ADR-0759: bound to work records' 22, the target left 23 and 24 unwritten after their
    // readers shipped in 0.87.0 and 0.93.0.
    expect(TARGET_EVENT_SCHEMA_VERSION).toBe(Math.max(...readableEventSchemaVersions));
  });

  it("plans a local-only activation, backs the store up, and applies the target schema", async () => {
    const root = await repository();
    const stage = await inspectEventWriterStage(root, ports());
    expect(stage).toMatchObject({
      disposition: "safe_apply",
      reason: "event_writer_activation_ready",
      currentSchemaVersion: 1,
      targetSchemaVersion: TARGET_EVENT_SCHEMA_VERSION,
      // ADR-0694: the Node registry is read every time, so a local-only checkout has authority too.
      authority: "repository_node_absent",
      blockers: [],
    });
    expect(stage.observationHash).toMatch(/^sha256:/u);

    const outcome = await applyEventWriterStage(root, stage, ports());
    expect(outcome).toMatchObject({
      status: "activated",
      receipt: { selectedEventSchemaVersion: TARGET_EVENT_SCHEMA_VERSION },
      backup: {
        path: `.lervo/data/event-writer-backups/schema-${TARGET_EVENT_SCHEMA_VERSION}`,
        eventDatabase: "copied",
        coordinate: "absent",
      },
    });
    expect((await inspectEventWriterCoordinate(root)).coordinate.selectedEventSchemaVersion).toBe(
      TARGET_EVENT_SCHEMA_VERSION,
    );
    const backup = resolve(
      root,
      `.lervo/data/event-writer-backups/schema-${TARGET_EVENT_SCHEMA_VERSION}`,
    );
    expect((await stat(resolve(backup, "events.sqlite"))).mode & 0o777).toBe(0o600);
    const copy = new DatabaseSync(resolve(backup, "events.sqlite"), { readOnly: true });
    try {
      expect(
        (copy.prepare("SELECT count(*) AS count FROM events").get() as { count: number }).count,
      ).toBeGreaterThan(0);
    } finally {
      copy.close();
    }
    expect(JSON.parse(await readFile(resolve(backup, "backup.json"), "utf8"))).toMatchObject({
      kind: "event_writer_activation_backup",
      targetEventSchemaVersion: TARGET_EVENT_SCHEMA_VERSION,
    });
    expect(await inspectEventWriterStage(root, ports())).toMatchObject({
      disposition: "current",
      currentSchemaVersion: TARGET_EVENT_SCHEMA_VERSION,
    });
  });

  it("blocks behind a stale generated hook reader before collecting any evidence", async () => {
    const root = await repository();
    const collectEvidence = vi.fn();
    const stage = await inspectEventWriterStage(
      root,
      ports({ hookReader: async () => "stale", collectEvidence }),
    );
    expect(stage.disposition).toBe("blocked");
    expect(stage.blockers).toEqual([
      expect.objectContaining({
        code: "terminal_hook_reader_stale",
        message: expect.stringContaining("terminal_integration"),
      }),
    ]);
    expect(collectEvidence).not.toHaveBeenCalled();
    expect(
      await activateLocalEventWriter(root, ports({ hookReader: async () => "stale" })),
    ).toEqual({ status: "held", code: "terminal_hook_reader_stale" });
    expect((await inspectEventWriterCoordinate(root)).coordinate.selectedEventSchemaVersion).toBe(
      1,
    );
    await expect(stat(resolve(root, ".lervo/data/event-writer-backups"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("holds a reader that cannot read the target schema without a backup or a write", async () => {
    const root = await repository();
    // A reader of the previous release, such as a Node that reads every version but the target.
    const older = ports({
      collectEvidence: async (input) => {
        const evidence = await collectEventReaderActivationEvidence(input);
        return {
          ...evidence,
          readers: evidence.readers.map((reader) => ({
            ...reader,
            capabilities: {
              ...reader.capabilities,
              readableEventSchemaVersions: reader.capabilities.readableEventSchemaVersions.filter(
                (version) => version < TARGET_EVENT_SCHEMA_VERSION,
              ),
            },
          })),
        } as never;
      },
    });
    const stage = await inspectEventWriterStage(root, older);
    expect(stage).toMatchObject({
      disposition: "blocked",
      targetSchemaVersion: TARGET_EVENT_SCHEMA_VERSION,
    });
    expect(stage.blockers).toEqual([
      expect.objectContaining({
        code: "event_writer_activation_blocked",
        message: expect.stringContaining(`event schema ${TARGET_EVENT_SCHEMA_VERSION}`),
      }),
    ]);
    expect(await activateLocalEventWriter(root, older)).toEqual({
      status: "held",
      code: "event_writer_activation_blocked",
    });
    expect((await inspectEventWriterCoordinate(root)).coordinate.selectedEventSchemaVersion).toBe(
      1,
    );
    await expect(stat(resolve(root, ".lervo/data/event-writer-backups"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("reports a stale Node reader with its exact remedy and never activates", async () => {
    const root = await repository();
    const blocked = ports({
      collectEvidence: async () => {
        throw new EventReaderInventoryError("reader_inventory_node_health_stale", "stale");
      },
    });
    const stage = await inspectEventWriterStage(root, blocked);
    expect(stage.blockers[0]).toMatchObject({
      code: "reader_inventory_node_health_stale",
      message: expect.stringContaining("lervo repository node status --json"),
    });
    expect(await activateLocalEventWriter(root, blocked)).toEqual({
      status: "held",
      code: "reader_inventory_node_health_stale",
    });
    expect((await inspectEventWriterCoordinate(root)).coordinate.selectedEventSchemaVersion).toBe(
      1,
    );
  });

  it("refuses an approved activation whose reader observation changed", async () => {
    const root = await repository();
    const stage = await inspectEventWriterStage(root, ports());
    await expect(
      applyEventWriterStage(
        root,
        { ...stage, observationHash: `sha256:${"0".repeat(64)}` },
        ports(),
      ),
    ).rejects.toMatchObject({ code: "event_writer_plan_stale" });
    expect((await inspectEventWriterCoordinate(root)).coordinate.selectedEventSchemaVersion).toBe(
      1,
    );
  });

  it("activates local-only checkouts automatically but leaves Node and Hub readers to upgrade", async () => {
    const local = await repository();
    expect(await activateLocalEventWriter(local, ports())).toMatchObject({
      status: "activated",
    });
    expect(await activateLocalEventWriter(local, ports())).toEqual({ status: "current" });

    const distributed = await repository();
    const fleet = ports({
      collectEvidence: async (input) => {
        const evidence = await collectEventReaderActivationEvidence(input);
        return {
          ...evidence,
          schemaVersion: 2,
          authority: {
            kind: "repository_node_fleet_v1",
            repositoryIdentityHash: `sha256:${"1".repeat(64)}`,
            inventoryHash: `sha256:${"2".repeat(64)}`,
          },
        } as never;
      },
    });
    expect((await activateLocalEventWriter(distributed, fleet)).status).toBe("held");
    expect(
      (await inspectEventWriterCoordinate(distributed)).coordinate.selectedEventSchemaVersion,
    ).toBe(1);
  });
});

it("checks the host reader for schema-4 launchers and holds legacy repository readers", async () => {
  const root = await repository();
  const knowledge = await import("@lervo/repository-knowledge");
  const { loadTerminalHookLauncher } = await import("../src/terminal-runtime.js");
  const launcher = await loadTerminalHookLauncher();
  const plan = await knowledge.createTerminalIntegrationPlan(root, launcher);
  await knowledge.applyTerminalIntegrationPlan({
    plan,
    runtimeContent: launcher,
    now: new Date(),
    recordApplied: () => undefined,
  });
  const runtime = await import("../src/terminal-runtime.js");
  const host = vi.spyOn(runtime, "hostTerminalHookReaderCurrent").mockResolvedValue(true);
  try {
    expect(await defaultEventWriterStagePorts.hookReader(root)).toBe("current");
    host.mockResolvedValue(false);
    expect(await defaultEventWriterStagePorts.hookReader(root)).toBe("stale");
    const content = "#!/usr/bin/env node\n";
    await writeFile(resolve(root, ".lervo/generated/terminal-hooks/runtime-v2.mjs"), content);
    await writeFile(
      resolve(root, ".lervo/generated/terminal-hooks/runtime-v2.json"),
      JSON.stringify({
        schemaVersion: 1,
        kind: "lervo_terminal_hook_runtime",
        contractId: "lervo_terminal_hooks_v2",
        runtimePath: ".lervo/generated/terminal-hooks/runtime-v2.mjs",
        byteCount: Buffer.byteLength(content),
        contentHash: knowledge.sha256(content),
      }),
    );
    host.mockResolvedValue(true);
    expect(await defaultEventWriterStagePorts.hookReader(root)).toBe("stale");
  } finally {
    host.mockRestore();
  }
});
