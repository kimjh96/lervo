// ADR-1013: how the work records that hold breaks left for later stand in the project's ledger.
import { workRecordEventSchemaVersion, writerEventSchemaVersion } from "@lervo/event-contract";
import { openProjectStorage } from "@lervo/project-storage";
import type { WorkState } from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

const CLOSED: readonly WorkState[] = ["done", "cancelled"];

/** `absent`: the ledger holds no such record. */
export type HoldingRecord = "open" | "closed" | "absent";

/** How each of `items` stands; null for a project whose store keeps no work records. */
export async function holdingRecords(
  root: string,
  items: readonly string[],
): Promise<Map<string, HoldingRecord> | null> {
  const storage = await openProjectStorage(root);
  try {
    if (writerEventSchemaVersion(storage.writableEventSchemaVersion) < workRecordEventSchemaVersion)
      return null;
    const { records } = readWorkLedger(storage);
    return new Map(
      items.map((item) => {
        const state = records.get(item)?.state;
        if (state === undefined) return [item, "absent"];
        return [item, CLOSED.includes(state) ? "closed" : "open"];
      }),
    );
  } finally {
    await storage.close();
  }
}
