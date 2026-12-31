import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { withKnowledgeSourceWrite } from "./knowledge-source-gate.js";
import { transactionRoot } from "./materialization-journal.js";
import {
  describeKnowledgeMaterializationOwner,
  knowledgeMaterializationMarkerError,
} from "./materialization-owner.js";

/**
 * Ends an interrupted write its own record cannot undo, in a root whose files Lervo can put back
 * by itself: `putFilesBack` does that first, and only then does the write's record go, with the
 * originals it kept. A stop in between leaves the record, so the files are put back again. Never
 * for a checkout: the record may hold the only copy of a person's save. False when the write is
 * already ended: then nothing is put back, because another process may have finished it.
 */
export function discardInterruptedKnowledgeMaterialization(input: {
  repositoryRoot: string;
  putFilesBack: () => Promise<void>;
}): Promise<boolean> {
  const root = resolve(input.repositoryRoot);
  const { putFilesBack } = input;
  return withKnowledgeSourceWrite(root, async () => {
    const owner = await describeKnowledgeMaterializationOwner({ repositoryRoot: root });
    if (owner.state === "live") throw knowledgeMaterializationMarkerError(owner);
    if (owner.state === "none") return false;
    await putFilesBack();
    await rm(transactionRoot(root), { recursive: true, force: true });
    return true;
  });
}
