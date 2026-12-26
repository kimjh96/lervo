import { posix } from "node:path";

import {
  readDocumentRouteClassificationsToKeep,
  readDocumentRouteClassificationViolationsToKeep,
  type DocumentRouteStateFiles,
} from "@lervo/repository-knowledge";

import { readPrivateGoingOn, writePrivate } from "./instruction-capture-private-file.js";

/**
 * The classifier's state files as private records of `root`, for one batch. Both files are read
 * here, before the batch is paid for: one that does not read is moved aside and named even when no
 * provider answers, and one that can be neither read nor moved throws while nothing is spent.
 */
export async function openDocumentRouteStateFiles(root: string): Promise<DocumentRouteStateFiles> {
  const files: DocumentRouteStateFiles = {
    read: (path, maximumBytes, knows) =>
      readPrivateGoingOn(root, posix.dirname(path), posix.basename(path), maximumBytes, knows),
    replace: (path, maximumBytes, value) =>
      writePrivate(root, posix.dirname(path), posix.basename(path), value, maximumBytes),
  };
  await readDocumentRouteClassificationsToKeep(files);
  await readDocumentRouteClassificationViolationsToKeep(files);
  return files;
}
