import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { statedRemovedNames } from "./document-code-names.js";
import {
  answeredCodeNames,
  type readSettledFreshnessAnswers,
} from "./document-freshness-assessment-store.js";
import type {
  DocumentFreshnessPublicationGroup,
  DocumentFreshnessReference,
  DocumentFreshnessRemovedName,
} from "./document-freshness-contract.js";
import { filesystemDocumentFreshnessOracle } from "./document-freshness-filesystem-oracle.js";
import { gitBlobNames } from "./document-freshness-joined-suspicion.js";
import { documentFreshnessPublicationGroup } from "./document-freshness-publication-group.js";
import { documentFreshnessReferences } from "./document-freshness-references.js";
import type { archiveScopes } from "./historical-documents.js";
import { sha256 } from "./integrity.js";

const MAXIMUM_TEXT_BYTES = 1024 * 1024;

/** The bytes of a regular file within the text bound, or null for anything else. */
function boundedDocumentBytes(path: string): Buffer | null {
  try {
    const stat = lstatSync(path);
    return stat.isFile() && stat.size <= MAXIMUM_TEXT_BYTES ? readFileSync(path) : null;
  } catch {
    return null;
  }
}

export interface ObservedDocument {
  path: string;
  documentHash: string;
  blobNames: string[];
  publicationGroup: DocumentFreshnessPublicationGroup;
  references: DocumentFreshnessReference[];
  removedNames: DocumentFreshnessRemovedName[];
}

/** Reads each document once and keeps only what a finding needs, never the bodies. */
export function observedDocuments(input: {
  root: string;
  paths: readonly string[];
  publicationRoot: string;
  scopes: ReturnType<typeof archiveScopes>;
  rolePaths: ReadonlySet<string>;
  removedNames: ReadonlyMap<string, readonly DocumentFreshnessRemovedName[]>;
  assessments: NonNullable<Awaited<ReturnType<typeof readSettledFreshnessAnswers>>>;
}): ObservedDocument[] {
  const oracle = filesystemDocumentFreshnessOracle(input.root);
  return input.paths.flatMap((path) => {
    const bytes = boundedDocumentBytes(resolve(input.root, path));
    if (bytes === null) return [];
    const content = bytes.toString("utf8");
    const documentHash = sha256(bytes);
    return {
      path,
      documentHash,
      blobNames: gitBlobNames(bytes),
      publicationGroup: documentFreshnessPublicationGroup({
        path,
        content,
        publicationRoot: input.publicationRoot,
        archiveScopes: input.scopes,
        rolePaths: input.rolePaths,
      }),
      references: documentFreshnessReferences({ path, content, oracle }),
      removedNames: statedRemovedNames(
        content,
        input.removedNames.get(path) ?? [],
        answeredCodeNames(input.assessments, path, documentHash),
      ),
    };
  });
}
