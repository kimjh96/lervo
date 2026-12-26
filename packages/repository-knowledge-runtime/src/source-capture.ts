import { execFile, execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { setImmediate as turnOfTheEventLoop } from "node:timers/promises";
import { promisify } from "node:util";

import {
  canonicalJson,
  recordSynchronousGitProcess,
  sha256,
  withProcessCostScope,
  type KnowledgeConvergenceBaseline,
} from "@lervo/repository-knowledge";

import {
  CHANGED_SINCE_HEAD_ARGUMENTS,
  CLOSING_OBSERVATION_ARGUMENTS,
  readClosingObservation,
} from "./closing-observation.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import {
  convergenceSourceCaptureSettings,
  type ConvergenceSourceCaptureSettings,
} from "./source-capture-settings.js";
import {
  MAXIMUM_ORDINARY_SOURCE_BYTES,
  ordinaryConvergenceSourceBytes,
  ordinaryConvergenceSourcePath,
  readOrdinaryConvergenceSource,
} from "./source-file.js";
import {
  openSourceHashCache,
  type CachedSourceHash,
  type SourceHashCache,
} from "./source-hash-cache.js";
import {
  symbolicConvergenceSourceBytes,
  assertSymbolicTargetsCaptured,
  repositoryLinkReference,
} from "./symbolic-source.js";
import { CONVERGENCE_DELEGATION_PATH } from "./delegation-contract.js";

const execute = promisify(execFile);
const MAXIMUM_GIT_OUTPUT_BYTES = 16 * 1024 * 1024;
/** Files an awaited capture observes before other repositories' work gets a turn. */
const SOURCES_PER_TURN = 64;

const GENERATED = [".lervo/state/", ".lervo/data/", ".lervo/generated/", "docs/knowledge/"];
export function convergenceSourcePath(path: string): boolean {
  return !GENERATED.some((prefix) => path === prefix.slice(0, -1) || path.startsWith(prefix));
}
export function convergenceSourceBytes(
  root: string,
  path: string,
  settings = convergenceSourceCaptureSettings(root),
): Buffer {
  const reference = settings.policy.symbolicReferences.find((item) => item.path === path);
  return reference
    ? symbolicConvergenceSourceBytes(root, reference)
    : ordinaryConvergenceSourceBytes(root, path);
}

/**
 * What a capture needs from whoever runs it: one Git answer, or a turn for other work. The steps
 * hold the order and every check once; a runner only decides whether to block or to wait.
 */
type CaptureStep = { kind: "git"; args: string[] } | { kind: "turn" };
type CaptureSteps<T> = Generator<CaptureStep, T, string>;

function sourceUnavailable(cause: unknown): KnowledgeConvergenceRuntimeError {
  return new KnowledgeConvergenceRuntimeError("knowledge_job_source_unavailable", { cause });
}

function* git(...args: string[]): CaptureSteps<string> {
  return yield { kind: "git", args };
}

/** Runs the steps with no await, for a fence that must stay next to the write it guards. */
function captureNow<T>(root: string, steps: CaptureSteps<T>): T {
  let next = steps.next();
  while (!next.done) {
    let answer = "";
    if (next.value.kind === "git") {
      const { args } = next.value;
      recordSynchronousGitProcess(args);
      try {
        answer = execFileSync("git", ["-C", root, ...args], {
          encoding: "utf8",
          maxBuffer: MAXIMUM_GIT_OUTPUT_BYTES,
          stdio: ["ignore", "pipe", "ignore"],
        });
      } catch (error) {
        throw sourceUnavailable(error);
      }
    }
    next = steps.next(answer);
  }
  return next.value;
}

/** ADR-0894: runs the same steps while the resident's other repositories go on. */
async function captureAwaited<T>(root: string, steps: CaptureSteps<T>): Promise<T> {
  let next = steps.next();
  while (!next.done) {
    let answer = "";
    if (next.value.kind === "turn") await turnOfTheEventLoop();
    else
      try {
        const { stdout } = await execute("git", ["-C", root, ...next.value.args], {
          encoding: "utf8",
          maxBuffer: MAXIMUM_GIT_OUTPUT_BYTES,
        });
        answer = stdout;
      } catch (error) {
        throw sourceUnavailable(error);
      }
    next = steps.next(answer);
  }
  return next.value;
}

function classifiedSource(bytes: Buffer): CachedSourceHash {
  let kind: "text" | "opaque" = "opaque";
  if (bytes.byteLength <= 256 * 1024) {
    try {
      if (!new TextDecoder("utf8", { fatal: true }).decode(bytes).includes("\0")) kind = "text";
    } catch {
      /* Opaque bytes stay out of text review. */
    }
  }
  return { contentHash: sha256(bytes), kind };
}

/** Exact metadata may reuse a non-racy hash; every other source is read through the same checks. */
function observeConvergenceSource(
  root: string,
  path: string,
  settings: ConvergenceSourceCaptureSettings,
  cache: SourceHashCache,
  derivedReferences: ConvergenceSourceCaptureSettings["policy"]["symbolicReferences"],
): CachedSourceHash & { byteLength: number } {
  // A reviewed reference wins; an undeclared in-repository link is captured the same way.
  const declared = settings.policy.symbolicReferences.find((item) => item.path === path);
  const reference = declared ?? repositoryLinkReference(root, path);
  if (reference) {
    if (declared === undefined) derivedReferences.push(reference);
    const bytes = symbolicConvergenceSourceBytes(root, reference);
    return { ...classifiedSource(bytes), byteLength: bytes.byteLength };
  }
  const stat = lstatSync(ordinaryConvergenceSourcePath(root, path), { bigint: true });
  if (stat.isFile() && stat.size <= BigInt(MAXIMUM_ORDINARY_SOURCE_BYTES)) {
    const cached = cache.lookup(path, stat);
    if (cached !== null) return { ...cached, byteLength: Number(stat.size) };
  }
  const hashedAtNs = BigInt(Date.now()) * 1_000_000n;
  const { bytes, stat: read } = readOrdinaryConvergenceSource(root, path);
  const observed = classifiedSource(bytes);
  if (BigInt(bytes.byteLength) === read.size) cache.record(path, read, hashedAtNs, observed);
  return { ...observed, byteLength: bytes.byteLength };
}

/** Current working-tree obligations; the complete capture still fences every repository source. */
export function captureConvergenceChangedPaths(root: string): string[] {
  return captureNow(root, closingSteps(null));
}

/** Observes afresh on every call, and refuses when HEAD is no longer the expected one. */
function* closingSteps(expectedHead: string | null): CaptureSteps<string[]> {
  const observation = readClosingObservation(yield* git(...CLOSING_OBSERVATION_ARGUMENTS));
  if (observation.head === null) throw sourceUnavailable(undefined);
  if (expectedHead !== null && observation.head !== expectedHead)
    throw new KnowledgeConvergenceRuntimeError("source_bytes_changed");
  const changed = observation.changed ?? (yield* git(...CHANGED_SINCE_HEAD_ARGUMENTS)).split("\0");
  return [
    ...new Set(
      [...changed, ...observation.untracked].filter(
        (path) => path.length > 0 && convergenceSourcePath(path),
      ),
    ),
  ].sort();
}

export interface ConvergenceSourceCapture {
  head: string;
  snapshotId: string;
  snapshotHash: string;
  sources: KnowledgeConvergenceBaseline["sources"];
}

/** Git ignore evidence excludes only untracked paths; tracked opaque assets remain in the capture. */
export function captureConvergenceSources(
  root: string,
  policyHash: string,
): ConvergenceSourceCapture {
  return withProcessCostScope("capture", () =>
    captureNow(root, sourceCaptureSteps(root, policyHash)),
  ).capture;
}

/**
 * The capture together with the closing changed-path observation its snapshot hash binds, so a
 * caller that needs both reads them from one closing observation instead of listing twice. It
 * lets other work run in between, so only a caller that fences the repository around it may use it.
 */
export function captureConvergenceSourcesWithChangedPaths(
  root: string,
  policyHash: string,
): Promise<{ capture: ConvergenceSourceCapture; changedPaths: string[] }> {
  return withProcessCostScope("capture", () =>
    captureAwaited(root, sourceCaptureSteps(root, policyHash)),
  );
}

function* sourceCaptureSteps(
  root: string,
  policyHash: string,
): CaptureSteps<{ capture: ConvergenceSourceCapture; changedPaths: string[] }> {
  const settings: ConvergenceSourceCaptureSettings = convergenceSourceCaptureSettings(root);
  const head = (yield* git("rev-parse", "HEAD")).trim();
  const listed = yield* git("ls-files", "-z", "--cached", "--others", "--exclude-standard");
  const paths = [
    ...new Set(listed.split("\0").filter((path) => path.length > 0 && convergenceSourcePath(path))),
  ].sort();
  if (paths.length > 20_000)
    throw new KnowledgeConvergenceRuntimeError("knowledge_source_limit_exceeded");
  const sources: KnowledgeConvergenceBaseline["sources"] = [];
  let totalBytes = 0;
  const cache = openSourceHashCache(root);
  const derivedReferences: ConvergenceSourceCaptureSettings["policy"]["symbolicReferences"] = [];
  try {
    for (const [index, path] of paths.entries()) {
      if (index > 0 && index % SOURCES_PER_TURN === 0) yield { kind: "turn" };
      let observed: CachedSourceHash & { byteLength: number };
      try {
        observed = observeConvergenceSource(root, path, settings, cache, derivedReferences);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      totalBytes += observed.byteLength;
      if (totalBytes > settings.policy.maximumRepositoryBytes)
        throw new KnowledgeConvergenceRuntimeError("knowledge_source_limit_exceeded");
      sources.push({ path, contentHash: observed.contentHash, kind: observed.kind });
    }
    cache.commit(new Set(sources.map((source) => source.path)));
  } finally {
    cache.close();
  }
  assertSymbolicTargetsCaptured(
    [...settings.policy.symbolicReferences, ...derivedReferences],
    sources.map((source) => source.path),
  );
  if (
    settings.delegationContentHash !== null &&
    sha256(ordinaryConvergenceSourceBytes(root, CONVERGENCE_DELEGATION_PATH, 64 * 1024)) !==
      settings.delegationContentHash
  )
    throw new KnowledgeConvergenceRuntimeError("source_bytes_changed");
  const changedPaths = yield* closingSteps(head);
  const snapshotHash = sha256(canonicalJson({ head, policyHash, sources, changedPaths }));
  return {
    capture: { head, snapshotId: `ksnap_${snapshotHash.slice(7, 31)}`, snapshotHash, sources },
    changedPaths,
  };
}
