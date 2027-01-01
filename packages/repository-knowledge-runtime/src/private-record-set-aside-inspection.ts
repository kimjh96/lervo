// Read-only: the private records kept aside wherever a repository's stages write their state.
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

import { knowledgeStoreViewInspection } from "./knowledge-store-view-inspection.js";
import {
  readSetAsidePrivateRecords,
  type SetAsidePrivateRecord,
} from "./private-record-set-aside.js";

/**
 * The records moved aside in the checkout and, under store authority, in the view its convergence
 * and freshness stages run in, oldest first. The view lies outside the checkout, so its records
 * are given by their absolute paths.
 */
export async function inspectSetAsidePrivateRecords(
  root: string,
  now: Date,
): Promise<readonly SetAsidePrivateRecord[]> {
  const { stateRoot } = await knowledgeStoreViewInspection(root);
  const own = await readSetAsidePrivateRecords(root, now);
  if (stateRoot === root) return own;
  const inView = await readSetAsidePrivateRecords(stateRoot, now);
  return [
    ...own,
    ...inView.map((record) => ({
      ...record,
      path: resolve(stateRoot, record.path),
      keptAt: resolve(stateRoot, record.keptAt),
    })),
  ].sort((left, right) => inOneOrder(left.at, right.at));
}
