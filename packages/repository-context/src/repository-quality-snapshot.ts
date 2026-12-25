import { realpath } from "node:fs/promises";
import {
  generatedInstructionPaths,
  instructionPathsFor,
  readInstructionSource,
  repositoryFileExists,
  resolveInstructionPrecedence,
  contextQualityTaskDigest,
  type InstructionSource,
} from "@lervo/context";
import { loadProjectManifest } from "@lervo/project";
import { loadRepositoryKnowledgePolicy } from "@lervo/repository-knowledge";
import { canonicalHash } from "@lervo/search";
import { MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS, type ContextQualityIngress } from "@lervo/schemas";

import { storeOwnerRuleSources, type StoreOwnerRules } from "./applied-instruction-context.js";

/** Current local read authority only. This observation grants no repository-write authority. */
export async function readRepositoryQualitySnapshot(
  root: string,
  ingress: ContextQualityIngress,
  /** Under store authority, the rules the store delivers instead of the rule folder. */
  storeRules?: StoreOwnerRules,
) {
  const manifest = await loadProjectManifest(root);
  if (manifest.projectId !== ingress.projectId) throw new TypeError("Project binding changed.");
  const policy = await loadRepositoryKnowledgePolicy(root);
  const nativePaths = instructionPathsFor(ingress.task.targetPaths);
  const stored = (await storeRules?.()) ?? null;
  const folder = stored === null ? await generatedInstructionPaths(root) : [];
  const paths = [...new Set([...nativePaths, ...folder])].sort();
  // Every instruction is one quality obligation (ADR-0819).
  if (paths.length + (stored?.length ?? 0) > MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS)
    throw new TypeError("Instruction catalog capacity exceeded.");
  const targets = {
    artifactKinds: ingress.task.artifactKinds,
    requestedActions: ingress.task.requestedActions,
    taskDigest: contextQualityTaskDigest(ingress),
  };
  const sources: InstructionSource[] =
    stored === null ? [] : storeOwnerRuleSources(stored, ingress.task.targetPaths, targets);
  for (const path of paths) {
    if (nativePaths.includes(path) && !(await repositoryFileExists(root, path))) continue;
    sources.push(await readInstructionSource(root, path, ingress.task.targetPaths, targets));
  }
  const scopeDigest = canonicalHash({
    root: await realpath(root),
    manifest,
    paths: ingress.task.targetPaths,
    authority: "current_local_repository_read_v1",
  });
  return {
    scopeDigest,
    policySetDigest: canonicalHash({
      policy,
      sources: sources.map(({ path, contentHash }) => ({ path, contentHash })),
    }),
    sources: resolveInstructionPrecedence(sources),
  };
}
