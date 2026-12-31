import { inOneOrder } from "@lervo/name-order-contract";

import type { DurableKnowledgeUserFileOperation } from "./durable-apply.js";
import { canonicalJson, sha256, stableId } from "./integrity.js";
import { INSTRUCTION_ENTRYPOINT_PATH } from "./recorded-entrypoints.js";
import type { RepositoryLayoutUserUpdate } from "./repository-layout-plan.js";
import type { RepositoryLayoutReferenceChange } from "./repository-layout-references.js";
import type { RepositorySource } from "./types.js";

function mediaTypeFor(source: RepositorySource): DurableKnowledgeUserFileOperation["mediaType"] {
  if (/\.mdx?$/iu.test(source.path)) return "text/markdown";
  if (/\.json$/iu.test(source.path)) return "application/json";
  if (/\.ya?ml$/iu.test(source.path)) return "application/yaml";
  if (/\.[cm]?js$/iu.test(source.path)) return "text/javascript";
  if (/\.[cm]?tsx?$/iu.test(source.path)) return "text/typescript";
  return "text/plain";
}

/**
 * The user-file updates for rewritten references, in path order. Without a document move they
 * stand alone, so each one carries its own exact content binding.
 */
export function planRepositoryLayoutReferenceUpdates(input: {
  projectId: string;
  referenceChanges: ReadonlyMap<string, RepositoryLayoutReferenceChange>;
  documentMoveCount: number;
}): {
  referenceOperations: DurableKnowledgeUserFileOperation[];
  userUpdates: RepositoryLayoutUserUpdate[];
} {
  const referenceOperations: DurableKnowledgeUserFileOperation[] = [
    ...input.referenceChanges.values(),
  ]
    .sort((left, right) => inOneOrder(left.source.path, right.source.path))
    .map((change) => ({
      path: change.source.path,
      action: "update",
      ownership: "user",
      mediaType: mediaTypeFor(change.source),
      content: change.content,
      expectedCurrentHash: change.source.contentHash,
      desiredHash: sha256(change.content),
    }));
  const userUpdates: RepositoryLayoutUserUpdate[] =
    input.documentMoveCount === 0
      ? referenceOperations.map((operation) => {
          const operationId = stableId("kdocop", {
            projectId: input.projectId,
            action: "refresh_instruction_routes",
            path: operation.path,
            beforeHash: operation.expectedCurrentHash,
            afterHash: operation.desiredHash,
          });
          return {
            operationId,
            approvalHash: sha256(
              canonicalJson({
                operationId,
                action: "update_user_document",
                path: operation.path,
                beforeHash: operation.expectedCurrentHash,
                afterHash: operation.desiredHash,
              }),
            ),
            path: operation.path,
            beforeHash: operation.expectedCurrentHash!,
            afterHash: operation.desiredHash,
            reason:
              operation.path === INSTRUCTION_ENTRYPOINT_PATH
                ? ("refresh_instruction_routes" as const)
                : ("normalize_agent_surface_references" as const),
          };
        })
      : [];
  return { referenceOperations, userUpdates };
}
