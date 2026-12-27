// A checkout with a bare remote and an event writer at schema 21, with its knowledge store in a
// state folder of the test's own, for tests of the knowledge store view.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  createEventReaderCapabilities,
  type ActivatableEventSchemaVersion,
} from "@lervo/event-contract";
import {
  applyEventWriterActivationPlan,
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  planEventWriterActivation,
} from "@lervo/project";
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import { afterEach, beforeEach } from "vitest";

import { git, rulePath, ruleText, write } from "./knowledge-store-migration-fixture.js";

const EVENT_SCHEMA_VERSION = 21;
const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;

/** Gives each test its own store state and removes every directory the fixtures made. */
export function isolateKnowledgeStoreState(): void {
  beforeEach(async () => {
    process.env.LERVO_USER_STATE_DIRECTORY = await temporaryDirectory("lervo-store-view-state-");
  });
  afterEach(async () => {
    if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
    else process.env.LERVO_USER_STATE_DIRECTORY = configured;
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });
}

/** A directory that `isolateKnowledgeStoreState` removes after the test. */
export async function temporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(resolve(tmpdir(), prefix));
  roots.push(directory);
  return directory;
}

/** Activates the checkout's event writer, as the follower does after an upgrade. */
export async function activateEventWriter(
  root: string,
  targetEventSchemaVersion: ActivatableEventSchemaVersion = EVENT_SCHEMA_VERSION,
): Promise<void> {
  const { projectId } = await loadProjectManifest(root);
  const evidence = {
    schemaVersion: 1 as const,
    projectId,
    observedAt: new Date().toISOString(),
    readers: [
      {
        readerId: "reader_local_runtime",
        readerKind: "local" as const,
        peerIdentityHash: null,
        capabilities: createEventReaderCapabilities(),
      },
    ],
  };
  const plan = await planEventWriterActivation({
    repositoryRoot: root,
    evidence,
    targetEventSchemaVersion,
  });
  await applyEventWriterActivationPlan({ plan, approval: plan.planId, currentEvidence: evidence });
}

/** A committed, pushed repository; `seed` adds files before the first commit. */
export async function storeRepository(seed: Record<string, string> = {}): Promise<string> {
  const base = await temporaryDirectory("lervo-store-fixture-");
  const remote = join(base, "remote.git");
  const root = join(base, "checkout");
  git(base, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  await mkdir(root);
  git(root, "init", "--quiet", "--initial-branch=main");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_store_fixture" }));
  await write(root, rulePath, ruleText);
  await write(root, ".lervo/knowledge/source-lineage/ab/lineage.json", '{"lineage":1}\n');
  await write(root, ".prettierignore", "node_modules/\n");
  for (const [path, content] of Object.entries(seed)) await write(root, path, content);
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "chore: seed");
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "--quiet", "origin", "main");
  git(root, "remote", "set-head", "origin", "main");
  await activateEventWriter(root);
  return root;
}

export async function withStore<T>(
  root: string,
  use: (storage: KnowledgeStoreStorage) => Promise<T>,
): Promise<T> {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}
