import { resolve } from "node:path";

import {
  readRelationWebRevision,
  refreshRelationWeb,
  RELATION_WEB_STATE_PATH,
} from "@lervo/repository-knowledge";

import { checkoutHead } from "./freshness-reverse-headers.js";

/**
 * The stored web when it describes `HEAD`; otherwise one incremental rebuild, which reads again
 * only documents whose content changed. The rebuild keeps the stored command catalog.
 */
export async function relationWebAtHead(root: string, now: Date): Promise<boolean> {
  const stored = readRelationWebRevision(resolve(root, RELATION_WEB_STATE_PATH));
  const head = await checkoutHead(root);
  if (head !== null && stored === head) return true;
  return (await refreshRelationWeb(root, { commands: "stored", now })).status === "current";
}
