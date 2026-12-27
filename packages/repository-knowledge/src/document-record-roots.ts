import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { DecisionTaxonomy } from "@lervo/project";

import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import { reservedRecordTrees } from "./document-layout.js";
import { REPOSITORY_KNOWLEDGE_POLICY_PATH, parseRepositoryKnowledgePolicy } from "./policy.js";

/**
 * The folders this checkout declares as records, whose documents say what was seen on their date:
 * `documentFreshness.recordRoots` of its knowledge policy and the reserved trees of its layout. A
 * checkout without a policy has the default roots; a policy that does not read is a failure.
 */
export async function repositoryRecordRoots(
  root: string,
  taxonomy: DecisionTaxonomy,
): Promise<string[]> {
  const path = resolve(root, REPOSITORY_KNOWLEDGE_POLICY_PATH);
  const bytes = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const policy = bytes === null ? {} : parseRepositoryKnowledgePolicy(bytes, path);
  const declared = documentFreshnessPolicy(policy).recordRoots;
  return [...new Set([...declared, ...reservedRecordTrees(taxonomy)])].sort();
}
