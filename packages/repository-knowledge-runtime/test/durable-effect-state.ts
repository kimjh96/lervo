import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { relative, resolve } from "node:path";

import { openSqliteDatabase } from "@lervo/sqlite-connection";
import type { OutboxStore } from "@lervo/storage-contract";

import { captureConvergenceSources } from "../src/source-capture.js";
import { fenceSiteOfStack } from "./lying-source-observation.js";

const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/**
 * Event types a stage may append between a decision check and the next exact fence, as the
 * source-fence census in `source-fences.md` argues: coordination and leases, spend accounting
 * and settled records that claim no currency. Every other type is a write that needs a fence.
 */
export const CENSUS_EXEMPT_EVENT_TYPES: ReadonlySet<string> = new Set([
  // Assignment coordination: leases scope work; every effect under them is fenced again.
  "assignment.created",
  "assignment.claimed",
  "assignment.completed",
  // What one provider call spent and which context it was given (ADR-0459). It is spent whatever the
  // source holds by then, and no step reads the source from it.
  "resource.usage.recorded",
  "context.selected",
  "document.loaded",
  // Freshness is its own subsystem: it never uses the convergence session and fences itself.
  "document.freshness.cycle.completed",
]);

/** Files under `.lervo/state/` that hold no durable effect, with the census reason. */
const EXEMPT_STATE_PATHS: readonly RegExp[] = [
  // Databases are compared by their rows below, not their pages.
  /\.sqlite(-wal|-shm|-journal)?$/u,
  // Content-addressed artifacts grant nothing until an event or settled state names them.
  /^cas\//u,
  // The observation clock probe, rewritten at every session opening.
  /^knowledge\/observation-clock-probe$/u,
  // Resident bookkeeping and rebuildable projections outside any obligation: the worker lock,
  // maintenance, retention, freshness, staleness, and document lifecycle readings, and provider
  // CLI detection. ADR-0597 adds the retention scan gate and the skill usage cursor: both only let
  // a later pass skip work, and a missing or invalid one rebuilds from the full event log.
  // ADR-0660 adds the retention wait: when and why a retention slice should come back, which a
  // missing or invalid one only delays to the resident's next retry.
  /^knowledge-worker\.lock$/u,
  /^knowledge\/(cas-retention-observation|cas-retention-scan|cas-retention-wait|maintenance-observation|maintenance-schedule|freshness-cycle|document-staleness|document-lifecycle|provider-clis|provider-cli-selection|requeue-cursor)\.json$/u,
  /^knowledge\/terminal-skills\/usage(-cursor)?\.json$/u,
  // ADR-0716: the suspicion queue replaced the staleness report as the freshness finding source.
  // Its sets, unchecked changes, resident checkpoint, and lock are private readings written by the
  // same observation, and grant no effect until a freshness candidate is made. They are not
  // rebuildable today: losing the sets after the checkpoint advanced loses those suspicions.
  /^knowledge\/freshness-suspicions\/(sets|unchecked|resident)\.json$/u,
  /^knowledge\/freshness-suspicions\/store\.lock$/u,
  // ADR-1066: what the same observation read about code names, for the next one to go on from. It is
  // made from committed blobs, rebuilt from Git when it is gone, and grants no effect.
  /^knowledge\/freshness-suspicions\/code-names\.json$/u,
  // ADR-1173: what the same observation read of each file and derived from it, for the next one to go
  // on from. Each entry names the bytes or the commit it was read from, a rebuild needs only the
  // repository, and no fence reads one. ADR-1188: the discovery keeps the same readings, and
  // `concept-files` with them. ADR-1206: `question-answers` is what Git said of the documents asked about. The harness test holds them to that.
  /^knowledge\/indexes\/query-preparation\/(author-histories|concept-files|document-facts|document-revisions|file-reads|kept-scan|kept-scan-witness|question-answers|source-units|staleness-judgments)(\.cache|\.shards\/[\da-f]{64}\.cache)$/u,
  // ADR-0743: the previous UTC day's owner rule report, and the temporary file it is renamed from.
  // The worker writes it beside convergence once the day has closed, from the turn judgments and
  // the rules in the store, never from a source the session captured, and no effect reads it.
  /^knowledge\/rule-reports\/(\d{4}-\d{2}-\d{2}\.json|\.\d{4}-\d{2}-\d{2}-[\da-f-]{36}\.tmp)$/u,
  // Answers of the normalization compiler, kept before the candidate's exact fence. Each is named
  // by the compiler and the exact document it answers for, so an edited document asks under another
  // name, and a candidate made from a kept answer still passes that fence and its own review.
  /^knowledge\/normalization-shards\//u,
];

function walkFiles(root: string, directory: string, skip: (path: string) => boolean): string[] {
  if (!existsSync(directory)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    const name = relative(root, path);
    if (skip(name)) continue;
    if (entry.isDirectory()) files.push(...walkFiles(root, path, skip));
    else if (entry.isSymbolicLink()) files.push(`${name} -> ${readlinkSync(path)}`);
    else if (entry.isFile()) files.push(`${name}:${digest(readFileSync(path))}`);
  }
  return files.sort();
}

/** Each private convergence workspace: its HEAD and every file it holds. */
function workspaces(root: string): string[] {
  const base = resolve(root, ".lervo/state/knowledge/convergence-workspaces");
  const found: string[] = [];
  const visit = (directory: string) => {
    if (!existsSync(directory)) return;
    if (existsSync(resolve(directory, ".git")) && lstatSync(resolve(directory, ".git")).isFile()) {
      const head = execFileSync("git", ["-C", directory, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).trim();
      found.push(
        `${relative(root, directory)} HEAD ${head}`,
        ...walkFiles(directory, directory, (name) => name === ".git"),
      );
      return;
    }
    for (const entry of readdirSync(directory, { withFileTypes: true }))
      if (entry.isDirectory()) visit(resolve(directory, entry.name));
  };
  visit(base);
  return found;
}

/**
 * Content-addressed artifact kinds a stage may store before its exact fence or while it settles a
 * refusal: receipts and result inputs that only a fenced settlement trusts, failure proofs, and
 * provider budget bookkeeping. Every other artifact is a durable write that needs a fence.
 */
export const CENSUS_EXEMPT_ARTIFACT_KINDS: ReadonlySet<string> = new Set([
  "stage_receipt",
  "stage_result",
  "convergence_input",
  "stage_failure",
  "private_stage_failure",
  // The failed assignment's own proof, written while a refusal settles.
  "convergence_assignment_failure",
  // How a provider's counters are read; only the usage record above names it.
  "resource_accounting_descriptor",
  // A waiting or attention record's dependency; it claims no currency.
  "lifecycle_currency",
]);

function artifactKind(bytes: Buffer): string {
  try {
    const value = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
    if (typeof value.kind === "string") return value.kind;
    // ADR-0667: the referenced form names its baseline instead of embedding it.
    if (
      ("baseline" in value || "baselineArtifactHash" in value) &&
      "receipts" in value &&
      "snapshotHash" in value
    )
      return "convergence_input";
    if ("stage" in value && "sourceSnapshotHash" in value && "resultSnapshotHash" in value)
      return "stage_receipt";
    if (
      ("input" in value || "inputReference" in value) &&
      "nextStage" in value &&
      "failureCode" in value
    )
      return "stage_result";
    return `unclassified(${Object.keys(value).sort().slice(0, 6).join(",")})`;
  } catch {
    return "opaque";
  }
}

/** Every artifact in the content store that the census does not exempt, by kind and hash. */
function artifacts(cas: string): string[] {
  const bodies: Buffer[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) bodies.push(readFileSync(path));
    }
  };
  visit(cas);
  // A part of a referenced input belongs to that input and carries no authority of its own.
  const parts = new Set<string>();
  for (const bytes of bodies) {
    if (artifactKind(bytes) !== "convergence_input") continue;
    const value = JSON.parse(bytes.toString("utf8")) as {
      baselineArtifactHash?: string;
      stageDataArtifactHashes?: Record<string, string>;
    };
    for (const hash of [
      value.baselineArtifactHash,
      ...Object.values(value.stageDataArtifactHashes ?? {}),
    ])
      if (typeof hash === "string") parts.add(hash.slice(7));
  }
  return bodies
    .flatMap((bytes) => {
      const kind = artifactKind(bytes);
      return CENSUS_EXEMPT_ARTIFACT_KINDS.has(kind) || parts.has(digest(bytes))
        ? []
        : [`${kind}:${digest(bytes)}`];
    })
    .sort();
}

function checkpoints(root: string): string[] {
  const path = resolve(root, ".lervo/state/knowledge/convergence-effects.sqlite");
  if (!existsSync(path)) return [];
  const db = openSqliteDatabase(path, { busyTimeoutMs: 5_000 });
  try {
    return (
      db.prepare("SELECT coordinate_hash, effect, artifact_hash FROM checkpoints").all() as {
        coordinate_hash: string;
        effect: string | null;
        artifact_hash: string;
      }[]
    )
      .map((row) => `${row.effect}:${row.coordinate_hash}:${row.artifact_hash}`)
      .sort();
  } finally {
    db.close();
  }
}

/**
 * Everything a convergence effect can make durable, except the event store, which callers read
 * through `unexemptEventsAfter`: HEAD, every ref, every captured source but the edited one,
 * private knowledge state (candidate, disposition, classification and normalization stores among
 * it), artifacts outside the census exemptions, effect checkpoints, and each private workspace's
 * HEAD and files. The content store is the one the stage writes to: a view records in its checkout.
 */
export function durableEffectState(
  f: { root: string; artifacts: { root: string } },
  editedPath: string,
): Record<string, unknown> {
  const { root } = f;
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  return {
    head: git("rev-parse", "HEAD"),
    refs: git("for-each-ref", "--format=%(refname) %(objectname)"),
    sources: captureConvergenceSources(root, "effect-state")
      .sources.filter((source) => source.path !== editedPath)
      .map((source) => `${source.path}:${source.contentHash}`),
    state: walkFiles(
      resolve(root, ".lervo/state"),
      resolve(root, ".lervo/state"),
      (name) =>
        name.startsWith("knowledge/convergence-workspaces") ||
        EXEMPT_STATE_PATHS.some((pattern) => pattern.test(name)),
    ),
    artifacts: artifacts(f.artifacts.root),
    checkpoints: checkpoints(root),
    workspaces: workspaces(root),
  };
}

/** Names the parts of two durable states that differ. */
export function durableStateChanges(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  const changes: string[] = [];
  for (const key of Object.keys(before)) {
    const a = before[key];
    const b = after[key];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if (Array.isArray(a) && Array.isArray(b)) {
      const added = b.filter((item) => !a.includes(item));
      const removed = a.filter((item) => !b.includes(item));
      // Retiring a private checkout carries no bytes anywhere.
      if (key === "workspaces" && added.length === 0) continue;
      changes.push(
        `${key}: +${JSON.stringify(added.slice(0, 3))} -${JSON.stringify(removed.slice(0, 3))}`,
      );
    } else changes.push(`${key}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
  }
  return changes;
}

export function latestEventSeq(events: OutboxStore): number {
  return events.latest()?.seq ?? 0;
}

/** Event types appended after `seq` that the census does not exempt. */
export function unexemptEventsAfter(events: OutboxStore, seq: number): string[] {
  const types: string[] = [];
  for (let afterSeq = seq; ;) {
    const page = events.list({ afterSeq, limit: 1000 });
    for (const event of page) {
      if (CENSUS_EXEMPT_EVENT_TYPES.has(event.type)) continue;
      // A waiting, attention or stale stage record claims no currency; a current one is settled
      // behind the exact settlement fence and must never follow an unrefused edit.
      if (
        event.type === "repository.knowledge.stage.recorded" &&
        (event.payload as { state?: string }).state !== "current"
      )
        continue;
      types.push(`${event.type}${event.type.endsWith("stage.recorded") ? " (current)" : ""}`);
    }
    if (page.length < 1000) return types;
    afterSeq = page.at(-1)!.seq;
  }
}

/** A source fence refusal and the fence site whose stack raised it. */
export interface FenceRefusal {
  kind: "exact" | "effect_sources" | "other";
  site: string;
}

/** Classifies a refusal by the stack that raised it. */
export function fenceRefusal(stack: string): FenceRefusal {
  return {
    kind: stack.includes("assertConvergenceSourceExact")
      ? "exact"
      : stack.includes("assertConvergenceEffectSources")
        ? "effect_sources"
        : "other",
    site: fenceSiteOfStack(stack),
  };
}
