// A stage whose result a lint finding stopped. The same files and the same list give the same finding,
// so it waits until one of them changes and is then tried once; no clock tries it again.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

import type { ProjectStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  KnowledgeStageLintError,
  replayKnowledgeConvergence,
  sha256,
  type KnowledgeConvergenceReplay,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";

import { readEvidenceArtifact } from "./verification-source-changes.js";

export const LINT_FAILED = "knowledge_lint_failed";
/** Each refresh of the list writes its manifest here. */
const LIST_MANIFESTS = ".lervo/state/knowledge/current/structural/manifests";

type Finding = { code: string; path: string };

function findingsOf(value: unknown): Finding[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Finding =>
          typeof (item as Finding | null)?.code === "string" &&
          typeof (item as Finding | null)?.path === "string",
      )
    : [];
}

async function hashOf(root: string, path: string): Promise<string | null> {
  const full = resolve(root, path);
  if (relative(root, full).split(sep)[0] === "..") return null;
  try {
    return createHash("sha256")
      .update(await readFile(full))
      .digest("hex");
  } catch {
    return null;
  }
}

/** The files the findings are about and the list, as they are now. */
export async function lintFailureWatch(
  root: string,
  findings: readonly Finding[],
): Promise<string> {
  const manifests = (await readdir(resolve(root, LIST_MANIFESTS)).catch(() => [])).sort();
  const paths = [
    ...new Set(findings.map(({ path }) => path)),
    ...manifests.map((name) => `${LIST_MANIFESTS}/${name}`),
  ].sort();
  const hashes: [string, string | null][] = [];
  for (const path of paths) hashes.push([path, await hashOf(root, path)]);
  return sha256(canonicalJson(hashes));
}

/** A lint stop's bytes are rolled back by now, so what it waits for is what stopped it. */
export async function noteLintFailureWatch(root: string, error: unknown): Promise<Error> {
  const failure = error instanceof Error ? error : new Error("Unknown convergence failure.");
  if (failure instanceof KnowledgeStageLintError)
    Object.assign(failure, { watched: await lintFailureWatch(root, failure.findings) });
  return failure;
}

/** Whether nothing the stage waits for has changed since it was stopped. */
export async function lintFailureHolds(
  root: string,
  dependency: { findings?: unknown; watched?: unknown },
): Promise<boolean> {
  if (typeof dependency.watched !== "string") return false;
  return (await lintFailureWatch(root, findingsOf(dependency.findings))) === dependency.watched;
}

/** The status of a lint stop names the findings and their files. */
export async function withLintFailureStatus(
  storage: Pick<ProjectStorage, "artifacts" | "events">,
  status: KnowledgeConvergenceStatus,
  replay: KnowledgeConvergenceReplay = () => replayKnowledgeConvergence(storage.events),
): Promise<KnowledgeConvergenceStatus> {
  if (status.reason !== LINT_FAILED) return status;
  const active = replay().find((row) => row.outcome === null);
  const evidence = await readEvidenceArtifact(
    storage.artifacts,
    active?.latest?.payload.dependencyHash,
  );
  const findings = findingsOf(evidence?.findings);
  return findings.length === 0 ? status : { ...status, lintFailure: findings };
}
