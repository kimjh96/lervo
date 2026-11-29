import { cp, readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";

/** A checkout of `projectId` at `root` with an initialized store, as `lervo init` leaves it. */
export async function initializeCheckout(root: string, projectId: string): Promise<void> {
  await applyInitPlan(await createInitPlan({ root, projectId }));
}

/** Appends `count` records to the checkout's store and returns its head event ID. */
export async function appendRecords(root: string, label: string, count = 1): Promise<string> {
  const storage = await openProjectStorage(root);
  try {
    let eventId = "";
    for (let index = 0; index < count; index += 1) {
      eventId = storage.events.append({
        eventId: `evt_${label}_${index}`,
        projectId: storage.manifest.projectId,
        runId: `run_${label}_${index}`,
        sessionId: `ses_${label}_${index}`,
        type: "run.requested",
        occurredAt: "2026-11-29T00:00:00.000Z",
        actor: { kind: "user" },
        schemaVersion: 1,
        policyVersion: `sha256:${"a".repeat(64)}`,
        payload: { requestDigest: `sha256:${"b".repeat(64)}`, role: "developer", risk: "low" },
      }).event.eventId;
    }
    return eventId;
  } finally {
    await storage.close();
  }
}

/** Copies a closed checkout's `.lervo` to another root, as a byte-for-byte carry would. */
export async function copyLervoDirectory(from: string, to: string): Promise<void> {
  await cp(resolve(from, ".lervo"), resolve(to, ".lervo"), { recursive: true });
}

/**
 * Every file under `root` with its bytes, so a test can prove a checkout was not changed. SQLite
 * may add its WAL index pair beside a store no process holds open, while a running Node already
 * holds them, so they are left out; every other byte, the records included, is compared.
 */
export async function snapshotTree(root: string): Promise<Record<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files: Record<string, string> = {};
  for (const entry of entries.filter((item) => item.isFile() && !/-(shm|wal)$/u.test(item.name))) {
    const path = resolve(entry.parentPath, entry.name);
    files[path.slice(root.length)] = (await readFile(path)).toString("base64");
  }
  return files;
}
