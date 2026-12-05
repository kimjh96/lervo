import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";

import { documentFreshnessKind } from "./document-freshness-kind.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import { updatedAfterSuspicion } from "./document-freshness-resident-order.js";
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
import { extractRelationDocument } from "./relation-web-extraction.js";
import { gitDocumentLifecyclePort } from "./document-lifecycle-git.js";
import type { RelationDocumentExtraction } from "./relation-web-model.js";
import { readCurrentRelationWeb } from "./relation-web-refresh.js";
import type { RelationWeb } from "./relation-web.js";

const execute = promisify(execFile);
const RESIDENT_PATH = ".lervo/state/knowledge/freshness-suspicions/resident.json";
const markdownPattern = /\.mdx?$/iu;
const declarationKinds = new Set(["supersedes", "supersedes_part", "amends"]);

/**
 * - `initialized`: no revision was checked before and no resident state exists, so this one
 *   becomes the start; history before it is never scanned. When the checked revision is missing
 *   or unreadable but resident sets or records remain, the checkpoint was lost: the gap is
 *   recorded as a lasting unchecked record (`checkpoint_lost`) and the result is `reset`.
 * - `unchanged`: HEAD is the revision already checked.
 * - `checked`: the commits since the checked revision were checked; `suspicionSetIds` are the sets
 *   recorded, none when they made no living document suspect. Suspicions past one set's bound go
 *   into further sets, so none is dropped.
 * - `reset`: the checked revision is not an ancestor of HEAD (history was rewritten or the branch
 *   changed), so HEAD becomes the start and the gap is recorded as unchecked
 *   (`relation_web_stale`: the web cannot describe a range that is not history).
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

/** A gap of rewritten history; no later check covers it, so its record stays. */
const HISTORY_REWRITTEN = "history_rewritten";
/** A gap after the checked revision was lost while resident state remained; its record stays. */
const CHECKPOINT_LOST = "checkpoint_lost";
const lastingSteps = new Set([HISTORY_REWRITTEN, CHECKPOINT_LOST]);

async function git(root: string, args: string[]): Promise<string> {
  const { stdout } = await execute("git", ["--no-optional-locks", "-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    timeout: 60_000,
    windowsHide: true,
  });
  return stdout;
}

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
 * Every added, modified, and deleted path between two revisions, renames as delete and add. None
 * is left out: a range Git cannot list throws, and the check is recorded as unchecked.
 */
async function changedPaths(
  root: string,
  base: string,
  head: string,
): Promise<{ changed: string[]; deleted: string[] }> {
  const records = (
    await git(root, ["diff", "--name-status", "--no-renames", "-z", base, head])
  ).split("\0");
  const changed: string[] = [];
  const deleted: string[] = [];
  for (let index = 0; index + 1 < records.length; index += 2) {
    const status = records[index]!;
    const path = records[index + 1]!;
    if (status === "" || path === "") continue;
    (status.startsWith("D") ? deleted : changed).push(path);
  }
  return { changed, deleted };
}

/**
 * The extractions at the checked revision of every changed document that declares a header
 * relation now, so a declaration it already made is not new. Only such a document can have made
 * one, so no other document is read; a document absent there was added, and all it declares is
 * new. One batched read covers them all, and a read that fails throws.
 */
async function previousExtractions(
  root: string,
  web: RelationWeb,
  base: string,
  paths: readonly string[],
): Promise<Map<string, RelationDocumentExtraction>> {
  const declaring = paths.filter(
    (path) =>
      markdownPattern.test(path) &&
      (web.documents
        .get(path)
        ?.edges.some(
          (edge) => declarationKinds.has(edge.kind) && edge.evidence.sourceDocument === path,
        ) ??
        false),
  );
  const blobs = await gitDocumentLifecyclePort(root).blobs(
    declaring.map((path) => `${base}:${path}`),
  );
  const previous = new Map<string, RelationDocumentExtraction>();
  for (const path of declaring) {
    const content = blobs.get(`${base}:${path}`);
    if (content !== null && content !== undefined)
      previous.set(path, extractRelationDocument({ path, content, observedRevision: base }));
  }
  return previous;
}

/**
 * ADR-0716 section 4: the resident computes suspicions when HEAD advances with commits no turn end
 * checked, and they enter the queue at once. Until turn ends record the commits they check, every
 * commit since the checked revision is one no turn end checked.
 */
export async function recordResidentDocumentFreshnessSuspicions(input: {
  root: string;
  head: string;
  now: Date;
}): Promise<ResidentFreshnessCheck> {
  const { root, head, now } = input;
  const checked = await readCheckedRevision(root);
  if (checked === head) return { status: "unchanged" };
  if (checked === null) {
    if (!(await residentStateExists(root))) {
      await writeCheckedRevision(root, head);
      return { status: "initialized" };
    }
    try {
      await recordDocumentFreshnessUncheckedChange(root, {
        enforcementPoint: "resident",
        changeDigest: sha256(canonicalJson({ lost: true, head })),
        reasonCode: "relation_web_stale",
        occurredAt: now.toISOString(),
        failedStep: CHECKPOINT_LOST,
      });
    } catch {
      return { status: "unchecked", reasonCode: "store_unavailable" };
    }
    await writeCheckedRevision(root, head);
    return { status: "reset" };
  }
  const changeDigest = sha256(canonicalJson({ base: checked, head }));
  const ancestor = await git(root, ["merge-base", "--is-ancestor", checked, head]).then(
    () => true,
    () => false,
  );
  if (!ancestor) {
    // The gap is recorded before HEAD becomes the start; a record that fails keeps the old start,
    // so the next cycle tries again instead of losing the range without a trace.
    try {
      await recordDocumentFreshnessUncheckedChange(root, {
        enforcementPoint: "resident",
        changeDigest,
        reasonCode: "relation_web_stale",
        occurredAt: now.toISOString(),
        baseRevision: checked,
        failedStep: HISTORY_REWRITTEN,
      });
    } catch {
      return { status: "unchecked", reasonCode: "store_unavailable" };
    }
    await writeCheckedRevision(root, head);
    return { status: "reset" };
  }
  let sets: DocumentFreshnessSuspicionSetV1[];
  try {
    sets = await residentSets({ root, base: checked, head, changeDigest, now });
  } catch (error) {
    const failedStep = error instanceof ResidentStepError ? error.step : undefined;
    // One record per start: a check that keeps failing from here replaces it, and the check that
    // finally covers the range clears it.
    await recordDocumentFreshnessUncheckedChange(root, {
      enforcementPoint: "resident",
      changeDigest,
      reasonCode: "relation_web_stale",
      occurredAt: now.toISOString(),
      baseRevision: checked,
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
  // A resident failure is recorded under the start it failed from, and the start moves only when
  // a check succeeds or after a lasting record of the gap (rewritten history, lost checkpoint). So
  // this success covers every resident record but the lasting ones. A clear that fails leaves them
  // for the next success; the range itself was checked, so the result is not unchecked.
  await clearDocumentFreshnessUncheckedChanges(
    root,
    (change) =>
      change.enforcementPoint === "resident" && !lastingSteps.has(change.failedStep ?? ""),
  ).catch(() => undefined);
  return { status: "checked", suspicionSetIds: sets.map((set) => set.suspicionSetId) };
}

async function residentSets(input: {
  root: string;
  base: string;
  head: string;
  changeDigest: string;
  now: Date;
}): Promise<DocumentFreshnessSuspicionSetV1[]> {
  const { changed, deleted } = await step("git_range", () =>
    changedPaths(input.root, input.base, input.head),
  );
  const web = await step("relation_web", () => readCurrentRelationWeb(input.root));
  const { recordRoots, summaryMinimumAreas } = documentFreshnessPolicy(
    await step("policy", () => loadRepositoryKnowledgePolicy(input.root)),
  );
  const previous = await step("headers", () =>
    previousExtractions(input.root, web, input.base, changed),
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
          git: (args) => git(input.root, args),
          base: input.base,
          head: input.head,
          suspicion,
          packages: web.packages,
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
