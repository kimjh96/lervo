import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

import { documentFreshnessKind } from "./document-freshness-kind.js";
import { previousHeaderExtractions } from "./document-freshness-previous-headers.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import { updatedAfterSuspicion } from "./document-freshness-resident-order.js";
import {
  residentChangedPaths,
  residentGit,
  residentStart,
  type ResidentStart,
} from "./document-freshness-resident-range.js";
import {
  MAXIMUM_SUSPECT_DOCUMENTS,
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";
import {
  clearDocumentFreshnessUncheckedChanges,
  readDocumentFreshnessSuspicionSets,
  readDocumentFreshnessUncheckedChanges,
  recordDocumentFreshnessSuspicionSet,
  recordDocumentFreshnessUncheckedChange,
} from "./document-freshness-suspicion-store.js";
import { documentFreshnessSuspicionsFor } from "./document-freshness-suspicion.js";
import { GENERATED_DURABLE_INSTRUCTION_DIRECTORY } from "./generated-durable-instructions.js";
import { canonicalJson, sha256, stableId } from "./integrity.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { readCurrentRelationWeb } from "./relation-web-refresh.js";

const RESIDENT_PATH = ".lervo/state/knowledge/freshness-suspicions/resident.json";

/**
 * - `initialized`: no revision was checked before and no resident state exists, so this one
 *   becomes the start; history before it is never scanned. When the checked revision is missing
 *   or unreadable but resident sets or records remain, the checkpoint was lost: the gap is
 *   recorded as a lasting unchecked record (`checkpoint_lost`) and the result is `reset`.
 * - `unchanged`: HEAD is the revision already checked.
 * - `checked`: everything that changed since the start was checked: the oldest range no check
 *   covered, else the checked revision. `suspicionSetIds` are the sets recorded, none when the
 *   changes made no living document suspect. Suspicions past one set's bound go into further
 *   sets, so none is dropped.
 * - `reset`: Git no longer holds any commit the check could start from, so HEAD becomes the start
 *   and the gap is recorded as a lasting unchecked record (`relation_web_stale`).
 * - `unchecked`: the check could not run; the revision is not advanced, so the next cycle retries.
 */
export type ResidentFreshnessCheck =
  | { status: "initialized" | "unchanged" | "reset" }
  | { status: "checked"; suspicionSetIds: string[] }
  | {
      status: "unchecked";
      reasonCode: "relation_web_stale" | "store_unavailable";
      /** The step that failed: `git_range`, `relation_web`, `policy`, or `headers`. */
      failedStep?: ResidentStep;
    };

type ResidentStep = "git_range" | "relation_web" | "policy" | "headers";

/** A resident step that failed, named so the unchecked record says what to look at. */
class ResidentStepError extends Error {
  constructor(
    readonly step: ResidentStep,
    cause: unknown,
  ) {
    super(`The resident freshness check failed at ${step}.`, { cause });
  }
}

async function step<T>(name: ResidentStep, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new ResidentStepError(name, error);
  }
}

/** The checked revision is a commit Git no longer holds, so no check can compare with it. */
const START_MISSING = "history_rewritten";
/** The checked revision was lost while resident state remained, so the gap's start is unknown. */
const CHECKPOINT_LOST = "checkpoint_lost";

/** Whether the resident left sets or unchecked records, so a missing checkpoint was lost. */
async function residentStateExists(root: string): Promise<boolean> {
  const [sets, unchecked] = await Promise.all([
    readDocumentFreshnessSuspicionSets(root),
    readDocumentFreshnessUncheckedChanges(root),
  ]);
  return (
    sets.some((set) => set.enforcementPoint === "resident") ||
    unchecked.some((change) => change.enforcementPoint === "resident")
  );
}

async function readCheckedRevision(root: string): Promise<string | null> {
  try {
    const path = resolve(root, RESIDENT_PATH);
    if (!(await lstat(path)).isFile()) return null;
    const value = JSON.parse(await readFile(path, "utf8")) as { checkedRevision?: unknown };
    return typeof value.checkedRevision === "string" &&
      /^[a-f0-9]{40,64}$/u.test(value.checkedRevision)
      ? value.checkedRevision
      : null;
  } catch {
    return null;
  }
}

async function writeCheckedRevision(root: string, checkedRevision: string): Promise<void> {
  const path = resolve(root, RESIDENT_PATH);
  const temporary = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, canonicalJson({ schemaVersion: 1, checkedRevision }), {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * ADR-0716 section 4: the resident computes suspicions when HEAD advances with commits no turn end
 * checked, and they enter the queue at once: commits by people, `unmanaged` sessions, turns that
 * never reached `Stop`, and merges from other machines. A commit a turn end recorded is skipped.
 */
export async function recordResidentDocumentFreshnessSuspicions(input: {
  root: string;
  head: string;
  now: Date;
  /**
   * The commit Lervo assembled for the knowledge store view, when `root` is one. It sets the
   * store's documents over the checkout's HEAD at once, so it proves no order between an edit and
   * the change that made a document suspect.
   */
  assembledCommit?: string | null;
}): Promise<ResidentFreshnessCheck> {
  const { root, head, now } = input;
  const checkedRevision = await readCheckedRevision(root);
  const unchecked = await readDocumentFreshnessUncheckedChanges(root);
  let start: ResidentStart;
  try {
    start = await residentStart(root, checkedRevision, unchecked);
  } catch {
    return { status: "unchecked", reasonCode: "relation_web_stale", failedStep: "git_range" };
  }
  const { base, covered } = start;
  if (base === head) return { status: "unchanged" };
  if (base === null) {
    if (checkedRevision === null && !(await residentStateExists(root))) {
      await writeCheckedRevision(root, head);
      return { status: "initialized" };
    }
    return recordLostStart({ root, head, now, checkedRevision });
  }
  const changeDigest = sha256(canonicalJson({ base, head }));
  let sets: DocumentFreshnessSuspicionSetV1[];
  try {
    sets = await residentSets({
      root,
      base,
      head,
      changeDigest,
      now,
      assembledCommit: input.assembledCommit ?? null,
    });
  } catch (error) {
    const failedStep = error instanceof ResidentStepError ? error.step : undefined;
    // One record per start: a check that keeps failing from here replaces it and keeps when the
    // range was first left unchecked, so the oldest start stays the oldest.
    const first = unchecked.find(
      (change) => change.enforcementPoint === "resident" && change.baseRevision === base,
    );
    await recordDocumentFreshnessUncheckedChange(root, {
      enforcementPoint: "resident",
      changeDigest,
      reasonCode: "relation_web_stale",
      occurredAt: first?.occurredAt ?? now.toISOString(),
      baseRevision: base,
      ...(failedStep === undefined ? {} : { failedStep }),
    }).catch(() => undefined);
    return {
      status: "unchecked",
      reasonCode: "relation_web_stale",
      ...(failedStep === undefined ? {} : { failedStep }),
    };
  }
  try {
    for (const set of sets) await recordDocumentFreshnessSuspicionSet(root, now, set);
    await writeCheckedRevision(root, head);
  } catch {
    return { status: "unchecked", reasonCode: "store_unavailable" };
  }
  // The range began at the oldest start Git holds, so this success covers every record that names
  // one. A record whose start is gone, or that names none (a lost checkpoint), stays. A clear that
  // fails leaves them for the next success; the range was checked, so the result is not unchecked.
  await clearDocumentFreshnessUncheckedChanges(
    root,
    (change) =>
      change.enforcementPoint === "resident" &&
      change.baseRevision !== undefined &&
      covered.has(change.baseRevision),
  ).catch(() => undefined);
  return { status: "checked", suspicionSetIds: sets.map((set) => set.suspicionSetId) };
}

/**
 * Records a gap no check can cover before HEAD becomes the start. A record that fails keeps the old
 * start, so the next cycle tries again instead of losing the range without a trace.
 */
async function recordLostStart(input: {
  root: string;
  head: string;
  now: Date;
  checkedRevision: string | null;
}): Promise<ResidentFreshnessCheck> {
  const { root, head, now, checkedRevision } = input;
  try {
    await recordDocumentFreshnessUncheckedChange(root, {
      enforcementPoint: "resident",
      changeDigest: sha256(
        canonicalJson(
          checkedRevision === null ? { lost: true, head } : { base: checkedRevision, head },
        ),
      ),
      reasonCode: "relation_web_stale",
      occurredAt: now.toISOString(),
      ...(checkedRevision === null
        ? { failedStep: CHECKPOINT_LOST }
        : { baseRevision: checkedRevision, failedStep: START_MISSING }),
    });
  } catch {
    return { status: "unchecked", reasonCode: "store_unavailable" };
  }
  await writeCheckedRevision(root, head);
  return { status: "reset" };
}

async function residentSets(input: {
  root: string;
  base: string;
  head: string;
  changeDigest: string;
  now: Date;
  assembledCommit: string | null;
}): Promise<DocumentFreshnessSuspicionSetV1[]> {
  const checked = new Set(
    (await readDocumentFreshnessSuspicionSets(input.root)).flatMap(
      (set) => set.checkedCommits ?? [],
    ),
  );
  const { changed, deleted } = await step("git_range", () =>
    residentChangedPaths(input.root, input.base, input.head, checked),
  );
  const web = await step("relation_web", () => readCurrentRelationWeb(input.root));
  const { recordRoots, summaryMinimumAreas } = documentFreshnessPolicy(
    await step("policy", () => loadRepositoryKnowledgePolicy(input.root)),
  );
  const previous = await step("headers", () =>
    previousHeaderExtractions(input.root, web, input.base, changed),
  );
  const { suspicions: all } = documentFreshnessSuspicionsFor({
    web,
    change: {
      changedPaths: changed,
      deletedPaths: deleted,
      previousExtractions: previous,
    },
    kindOf: (path) =>
      documentFreshnessKind({
        path,
        recordRoots,
        historical: web.documents.get(path)?.historical ?? false,
        toolGenerated: path.startsWith(`${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/`),
      }),
    summaryMinimumAreas,
  });
  // ADR-0716 section 4: a document the range changed at or after what made it suspect was updated
  // there, as a staged living document is at the commit gate, so it is not queued.
  const changedSet = new Set(changed);
  const suspicions: typeof all = [];
  for (const suspicion of all) {
    const updated =
      changedSet.has(suspicion.documentPath) &&
      (await step("git_range", () =>
        updatedAfterSuspicion({
          git: (args) => residentGit(input.root, args),
          base: input.base,
          head: input.head,
          suspicion,
          packages: web.packages,
          assembledCommit: input.assembledCommit,
        }),
      ));
    if (!updated) suspicions.push(suspicion);
  }
  const occurredAt = input.now.toISOString();
  const sets: DocumentFreshnessSuspicionSetV1[] = [];
  for (let offset = 0; offset < suspicions.length; offset += MAXIMUM_SUSPECT_DOCUMENTS)
    sets.push({
      schemaVersion: 1,
      suspicionSetId: stableId("kfsus", { changeDigest: input.changeDigest, occurredAt, offset }),
      enforcementPoint: "resident",
      changeDigest: input.changeDigest,
      baseRevision: input.base,
      headRevision: input.head,
      workId: null,
      occurredAt,
      documents: suspicions.slice(offset, offset + MAXIMUM_SUSPECT_DOCUMENTS).map((suspicion) => ({
        ...suspicion,
        settlement: { settlement: "queued", documentHash: null, occurredAt },
      })),
      truncatedCount: 0,
    });
  return sets;
}
