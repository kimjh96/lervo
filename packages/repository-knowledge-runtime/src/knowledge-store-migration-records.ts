// What a migration keeps beside the store: its phase events, its plan document in CAS, and the
// byte-exact backup of every planned file under `backups/<planId>/` (migration.md "Apply").
import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { knowledgeStoreDirectory, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeStoreMigrationCycle,
  knowledgeStoreMigrationPlanBytes,
  parseKnowledgeStoreMigrationPlan,
  sha256,
  type KnowledgeStoreMigrationPlan,
  type KnowledgeStoreMigrationRecord,
} from "@lervo/repository-knowledge";

import {
  readKnowledgeContent,
  readKnowledgeStore,
  recordKnowledgeStoreEvent,
  recordKnowledgeStoreEventAtVersion,
} from "./knowledge-store.js";

export interface KnowledgeStoreMigrationPhaseRecord {
  phase: "planned" | "applied" | "verified" | "restored";
  storeVersion: number;
  restoredFromVersion?: number;
  checks?: readonly { checkId: string; result: "passed" | "failed" }[];
}

/**
 * The identity of a phase event: its plan, phase, the plan's cycle (how many restores came
 * before), and a verify's check results. A retry after a crash is the same event; an apply after
 * a restore is a new one, so the store authority it sets is never dropped as a duplicate.
 */
export function knowledgeStoreMigrationPhaseIdentity(input: {
  planId: string;
  phase: string;
  cycle: number;
  checks?: readonly { checkId: string; result: string }[] | undefined;
}): unknown {
  return {
    planId: input.planId,
    phase: input.phase,
    cycle: input.cycle,
    checks: input.checks ?? null,
  };
}

interface RecordedPlan {
  planId: string;
  repositoryId: string;
  itemCount: number;
  planDigest: string;
}

/** Records one phase of `plan` (`knowledge.migration.recorded`) in the plan's current cycle. */
export function recordKnowledgeStoreMigrationPhase(
  storage: KnowledgeStoreStorage,
  plan: RecordedPlan,
  record: KnowledgeStoreMigrationPhaseRecord,
  now: Date,
): string {
  const { payload, identity } = phaseEvent(storage, plan, record, now);
  return recordKnowledgeStoreEvent(storage, "knowledge.migration.recorded", payload, identity);
}

/**
 * Records `restored` only while the store is still at `version`, the one restore compared with the
 * repository; `false` when it moved. A version that lands first may hold an owner rule no reader
 * of the repository would see, and one that lands after meets `repository` authority.
 */
export function recordKnowledgeStoreMigrationRestored(
  storage: KnowledgeStoreStorage,
  plan: RecordedPlan,
  version: number,
  now: Date,
): boolean {
  const { payload, identity } = phaseEvent(
    storage,
    plan,
    { phase: "restored", storeVersion: version, restoredFromVersion: version },
    now,
  );
  return (
    recordKnowledgeStoreEventAtVersion(
      storage,
      version,
      "knowledge.migration.recorded",
      payload,
      identity,
    ) !== null
  );
}

function phaseEvent(
  storage: KnowledgeStoreStorage,
  plan: RecordedPlan,
  record: KnowledgeStoreMigrationPhaseRecord,
  now: Date,
) {
  const { checks, restoredFromVersion, ...rest } = record;
  const cycle = knowledgeStoreMigrationCycle(
    readKnowledgeStore(storage).migrations.get(plan.planId),
  );
  return {
    payload: {
      projectId: storage.manifest.projectId,
      repositoryId: plan.repositoryId,
      planId: plan.planId,
      itemCount: plan.itemCount,
      planDigest: plan.planDigest,
      ...rest,
      ...(restoredFromVersion === undefined ? {} : { restoredFromVersion }),
      ...(checks === undefined ? {} : { checks: checks.map((check) => ({ ...check })) }),
      occurredAt: now.toISOString(),
    },
    identity: knowledgeStoreMigrationPhaseIdentity({
      planId: plan.planId,
      phase: record.phase,
      cycle,
      checks,
    }),
  };
}

/** Stores the plan document in CAS and returns its digest, the `planDigest` events name. */
export async function storeKnowledgeStoreMigrationPlan(
  storage: KnowledgeStoreStorage,
  plan: KnowledgeStoreMigrationPlan,
): Promise<string> {
  const bytes = knowledgeStoreMigrationPlanBytes(plan);
  const stored = await storage.artifacts.put(bytes);
  if (stored.contentHash !== sha256(bytes))
    throw new Error("The knowledge migration plan document did not store as its digest.");
  return stored.contentHash;
}

/** The plan document a recorded plan names, read and checked from CAS. */
export async function readKnowledgeStoreMigrationPlan(
  storage: KnowledgeStoreStorage,
  record: Pick<KnowledgeStoreMigrationRecord, "planDigest">,
): Promise<KnowledgeStoreMigrationPlan> {
  return parseKnowledgeStoreMigrationPlan(await readKnowledgeContent(storage, record.planDigest));
}

export interface KnowledgeStoreMigrationBackupFile {
  path: string;
  contentHash: string;
  /** `120000` for a symbolic link, whose bytes are its target. */
  mode: string;
}

function backupDirectory(projectId: string, planId: string, home?: string): string {
  return join(knowledgeStoreDirectory(projectId, home), "backups", planId);
}

/**
 * Writes every planned file's bytes under `backups/<planId>/files/` with a manifest of their
 * hashes, then renames the manifest into place last, so a backup with a manifest is whole. An
 * existing complete backup is kept as it is, so applying the same plan again changes nothing.
 */
export async function writeKnowledgeStoreMigrationBackup(input: {
  projectId: string;
  planId: string;
  files: readonly (KnowledgeStoreMigrationBackupFile & { bytes: Uint8Array })[];
  home?: string;
}): Promise<string> {
  const directory = backupDirectory(input.projectId, input.planId, input.home);
  const manifestPath = join(directory, "manifest.json");
  if (
    await lstat(manifestPath).then(
      () => true,
      () => false,
    )
  )
    return directory;
  // A plan with no file to move still leaves a whole backup: an empty manifest.
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const file of input.files) {
    if (sha256(file.bytes) !== file.contentHash)
      throw new Error(`The backup of ${file.path} does not match its planned hash.`);
    const target = join(directory, "files", file.path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, file.bytes, { mode: 0o600 });
  }
  const manifest = input.files.map(({ path, contentHash, mode }) => ({ path, contentHash, mode }));
  await writeFile(`${manifestPath}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(`${manifestPath}.tmp`, manifestPath);
  return directory;
}

/** Every backed-up file with its bytes, each checked against the hash the backup recorded. */
export async function readKnowledgeStoreMigrationBackup(input: {
  projectId: string;
  planId: string;
  home?: string;
}): Promise<(KnowledgeStoreMigrationBackupFile & { bytes: Uint8Array })[]> {
  const directory = backupDirectory(input.projectId, input.planId, input.home);
  const manifest = JSON.parse(
    await readFile(join(directory, "manifest.json"), "utf8"),
  ) as KnowledgeStoreMigrationBackupFile[];
  return Promise.all(
    manifest.map(async (file) => {
      const bytes = new Uint8Array(await readFile(join(directory, "files", file.path)));
      if (sha256(bytes) !== file.contentHash)
        throw new Error(`The backup of ${file.path} no longer matches its recorded hash.`);
      return { ...file, bytes };
    }),
  );
}
