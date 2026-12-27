import { execFile } from "node:child_process";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { canonicalJson, personHeldPublicationPages, sha256 } from "@lervo/repository-knowledge";
import { defaultRepositoryHoldPath } from "@lervo/repository-registry";
import type { ProjectStorage } from "@lervo/project-storage";
import type { OutboxStore } from "@lervo/storage-contract";

import { observeConvergenceQueue } from "./convergence-queue-observation.js";
import { captureExchangeFence } from "./instruction-capture-exchange-wait.js";
import { readCiReadingState } from "./owner-rule-ci-runs.js";
import { baseBranchIdentityElsewhere, repositoryHeadIdentity } from "./repository-head-identity.js";
import { earliestMoment, residentLocalWake } from "./resident-local-wake.js";
import { convergenceSourceCaptureSettings } from "./source-capture-settings.js";

const execute = promisify(execFile);
const MAXIMUM_OBSERVED_PATHS = 20_000;
const KNOWLEDGE_STATE = ".lervo/state/knowledge";

export interface ConvergenceSourceFingerprint {
  /** Repository, policy, delegation, candidate, event-head and outbox observation digest. */
  fingerprint: string;
  /** The repository-only part, stable while other processes append unrelated events. */
  sourceDigest: string;
  /**
   * Earliest moment a pending or lease-expired knowledge delivery becomes claimable, or a local
   * time-based stage falls due, whichever comes first.
   */
  earliestAvailableAt: number | null;
  /**
   * ADR-0595: the earliest future moment a local time-based stage (practice, the daily skill
   * usage window) falls due. Every host runs these, so a non-owner wakes for them too.
   */
  localWakeAt?: number | null;
}

/** The earlier of two optional moments. */
export { earliestMoment };

/**
 * ADR-0894: awaited, because one resident process serves every repository, and a slow Git here
 * would hold them all. It has no time limit, so no answer is lost to one (ADR-0892).
 */
async function git(root: string, args: string[]): Promise<string> {
  const { stdout } = await execute("git", ["--no-optional-locks", "-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

function metadata(path: string): string[] | null {
  try {
    const stat = lstatSync(path, { bigint: true });
    return [
      stat.isDirectory() ? "directory" : stat.isFile() ? "file" : "other",
      stat.size.toString(),
      stat.mtimeNs.toString(),
      stat.ctimeNs.toString(),
      stat.ino.toString(),
    ];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Paths named by porcelain v2 records; a second edit of a dirty file changes only its metadata. */
function porcelainStatusPaths(status: string): string[] {
  const records = status.split("\0");
  const paths: string[] = [];
  for (let index = 0; index < records.length; index++) {
    const record = records[index]!;
    if (record.length === 0 || record.startsWith("# ")) continue;
    const fields = record.split(" ");
    if (record[0] === "1" && fields.length >= 9) paths.push(fields.slice(8).join(" "));
    else if (record[0] === "2" && fields.length >= 10) {
      paths.push(fields.slice(9).join(" "));
      const original = records[++index];
      if (original === undefined || original.length === 0)
        throw new Error("Invalid repository status rename record.");
      paths.push(original);
    } else if (record[0] === "u" && fields.length >= 11) paths.push(fields.slice(10).join(" "));
    else if ((record[0] === "?" || record[0] === "!") && record[1] === " ")
      paths.push(record.slice(2));
    else throw new Error("Invalid repository status record.");
    if (paths.length > MAXIMUM_OBSERVED_PATHS)
      throw new Error("Repository status observation limit exceeded.");
  }
  return paths;
}

/**
 * Candidate stores are ignored by Git, so their shard and entry metadata is observed directly.
 * `depth` 2 reaches each entry; ADR-0599's non-owner digest stops at the shards (depth 1), whose
 * metadata moves whenever an entry is renamed in or out.
 */
function candidateMetadata(root: string, depth = 2): unknown[] {
  const state = resolve(root, KNOWLEDGE_STATE);
  let stores: string[];
  try {
    stores = readdirSync(state)
      .filter((name) => name.endsWith("candidates"))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const observed: unknown[] = [];
  let count = 0;
  const visit = (path: string, depth: number) => {
    if (++count > MAXIMUM_OBSERVED_PATHS) throw new Error("Candidate observation limit exceeded.");
    const own = metadata(path);
    observed.push([path.slice(state.length + 1), own]);
    if (own?.[0] !== "directory" || depth === 0) return;
    for (const name of readdirSync(path).sort()) visit(resolve(path, name), depth - 1);
  };
  for (const store of stores) visit(resolve(state, store), depth);
  return observed;
}

/**
 * ADR-0601: the identity of every knowledge candidate store entry. These stores live under
 * `.lervo/state`, outside the repository snapshot, so a cache of anything read from them keys on it.
 */
export function knowledgeCandidateStoreIdentity(root: string): string {
  return sha256(canonicalJson(candidateMetadata(root)));
}

/**
 * ADR-0463 adds the freshness findings digest and the hold store to the fence, so a changed
 * detection report or an owner hold wakes the resident; candidate stores are observed above.
 */
function freshnessObservation(root: string): unknown {
  let findingsDigest: unknown = null;
  try {
    const path = resolve(root, KNOWLEDGE_STATE, "freshness-cycle.json");
    if ((metadata(path)?.[0] ?? null) === "file")
      findingsDigest =
        (JSON.parse(readFileSync(path, "utf8")) as { findingsDigest?: unknown }).findingsDigest ??
        null;
  } catch {
    findingsDigest = "unreadable";
  }
  const holds = resolve(root, KNOWLEDGE_STATE, "freshness-holds");
  let entries: unknown[] = [];
  try {
    entries = readdirSync(holds)
      .sort()
      .slice(0, 1_024)
      .map((name) => [name, metadata(resolve(holds, name))]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { findingsDigest, holds: entries };
}

/** ADR-0467: a newly queued owner turn wakes the resident; names only, never the turn text. */
function instructionCaptureQueueNames(root: string): string[] {
  try {
    return readdirSync(resolve(root, KNOWLEDGE_STATE, "instruction-capture", "queue"))
      .filter((name) => name.endsWith(".json"))
      .sort()
      .slice(0, 1_024);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * ADR-0610: the base branch the store view reads while the checkout is elsewhere. This digest is
 * also the one for a checkout whose Git metadata cannot be read directly (ADR-0599), so that state
 * enters the digest under its own name instead of failing it. A base that moves there starts no
 * cycle by itself; the next cycle anything else starts reads it.
 */
function observedBaseBranch(root: string): unknown {
  try {
    return baseBranchIdentityElsewhere(root);
  } catch {
    return "unreadable";
  }
}

/** `ls-files -v` tags a `skip-worktree` path `S`, and an `assume-unchanged` path in lower case. */
const HIDDEN_FROM_STATUS = /^[Sa-z]/u;

/**
 * ADR-1051: the paths Git was told not to compare with the working tree. A sparse checkout removes
 * and restores files through this bit alone, so neither `status` nor the head shows it.
 */
async function pathsHiddenFromStatus(root: string): Promise<string[]> {
  const listed = await git(root, ["ls-files", "-v", "-z"]);
  return listed.split("\0").filter((entry) => HIDDEN_FROM_STATUS.test(entry));
}

/**
 * The cheap change fence of ADR-0461. Any read failure propagates so the caller runs a full cycle;
 * equality proves only that the observed inputs did not change, never document currency. The index's
 * own size and times stay out (ADR-1051): Git rewrites them when no byte of the repository moved, and
 * `status` shows every staged change. What `status` leaves out is listed beside it.
 */
export async function convergenceRepositoryDigest(root: string): Promise<string> {
  const head = (await git(root, ["rev-parse", "HEAD"])).trim();
  if (!/^[a-f0-9]{40,64}$/u.test(head)) throw new Error("Repository head observation is invalid.");
  const status = await git(root, ["status", "--porcelain=v2", "-z", "--untracked-files=all"]);
  const base = observedBaseBranch(root);
  const settings = convergenceSourceCaptureSettings(root);
  return sha256(
    canonicalJson({
      head,
      // Absent on the base branch, where `head` already moves with it.
      ...(base === null ? {} : { base }),
      status: sha256(status),
      hidden: sha256(canonicalJson(await pathsHiddenFromStatus(root))),
      dirty: porcelainStatusPaths(status).map((path) => [path, metadata(resolve(root, path))]),
      policy: sha256(canonicalJson(settings.policy)),
      delegation: settings.delegationContentHash,
      candidates: sha256(canonicalJson(candidateMetadata(root))),
      materialization: metadata(resolve(root, KNOWLEDGE_STATE, "materialization-transaction")),
      freshness: freshnessObservation(root),
      instructionCapture: instructionCaptureQueueNames(root),
      // ADR-0927: Git shows no change to an ignored page, so one a person replaced wakes a cycle.
      personHeldPages: await personHeldPublicationPages(root).catch(() => "unreadable"),
    }),
  );
}

/**
 * ADR-0599: the digest a non-owner resident fences on. A non-owner inspects nothing (ADR-0597),
 * so it needs only what changes its host-local duties or its next role: HEAD, refs and index from
 * file metadata, the capture settings, the candidate shards, and the freshness, materialization
 * and owner-turn queue state. It runs no Git process and walks no candidate entry. A
 * working-tree-only edit is left to the owner: a non-owner's duties never read the working tree,
 * and a takeover changes the verdict in the fingerprint, so the new owner's first cycle runs the
 * full digest (ADR-0602).
 */
export function nonOwnerRepositoryDigest(root: string): string {
  const settings = convergenceSourceCaptureSettings(root);
  return sha256(
    canonicalJson({
      scope: "non_owner",
      repository: repositoryHeadIdentity(root),
      policy: sha256(canonicalJson(settings.policy)),
      delegation: settings.delegationContentHash,
      candidates: sha256(canonicalJson(candidateMetadata(root, 1))),
      materialization: metadata(resolve(root, KNOWLEDGE_STATE, "materialization-transaction")),
      freshness: freshnessObservation(root),
      instructionCapture: instructionCaptureQueueNames(root),
    }),
  );
}

/** The non-owner digest, or the full one when the checkout's Git metadata cannot be read directly. */
async function residentRepositoryDigest(root: string, owner: boolean): Promise<string> {
  if (owner) return convergenceRepositoryDigest(root);
  try {
    return nonOwnerRepositoryDigest(root);
  } catch {
    return convergenceRepositoryDigest(root);
  }
}

export async function convergenceSourceFingerprint(input: {
  repositoryRoot: string;
  events: OutboxStore;
  /** The store's paths, so its work ledger read is reused across observations (ADR-0736). */
  paths?: ProjectStorage["paths"];
  /** ADR-0597: this resident's delay for the shared day-boundary wake. */
  wakeOffsetMilliseconds?: number;
  /**
   * ADR-0599: false when this host's last ownership verdict is not owner. A host without an
   * ownership observation, and any owner, keeps the full digest.
   */
  owner?: boolean;
}): Promise<ConvergenceSourceFingerprint> {
  const sourceDigest = await residentRepositoryDigest(input.repositoryRoot, input.owner !== false);
  const now = Date.now();
  const { practiceDue, localWakeAt, exchange } = residentLocalWake(
    input.repositoryRoot,
    now,
    input.wakeOffsetMilliseconds ?? 0,
  );
  const offset = input.wakeOffsetMilliseconds ?? 0;
  // ADR-0727, ADR-0736: work records count only while an owner's messages wait for their open
  // records, and then only those records' states.
  const queue = observeConvergenceQueue(input.events, {
    owner: input.owner !== false,
    exchange: captureExchangeFence(
      { events: input.events, ...(input.paths === undefined ? {} : { paths: input.paths }) },
      exchange,
    ),
  });
  return {
    fingerprint: sha256(
      canonicalJson({
        sourceDigest,
        ...queue,
        // ADR-0727: neither the terminal skill queue nor the practice state enters by metadata.
        // Only the resident's own cycle writes the practice state, and `practiceDue` reads what in
        // it is due; queued turns are due by time, through `localWakeAt` below.
        practiceDue,
        // ADR-0595: the host hold store lives outside the repository, so a hold or its release
        // changes the fence explicitly and wakes a backed-off held resident.
        repositoryHolds: metadata(defaultRepositoryHoldPath()),
        // ADR-0962: the CI runs of the day's rule report are read outside the cycle; the end of a
        // reading changes the fence, so the cycle that writes the waiting report runs.
        ciReading: readCiReadingState(input.repositoryRoot).settled,
        // The daily skill usage window; `localWakeAt` wakes the resident when it rolls over.
        terminalSkillsDay: new Date(now - offset).toISOString().slice(0, 10),
      }),
    ),
    sourceDigest,
    earliestAvailableAt: earliestMoment(queue.earliestAvailableAt, localWakeAt),
    localWakeAt,
  };
}
