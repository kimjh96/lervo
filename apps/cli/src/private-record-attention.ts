import type { PrivateRecordsSetAsideAttentionItemV1 } from "@lervo/application-contract";
import type { SetAsidePrivateRecord } from "@lervo/repository-knowledge-runtime";

/** The item names this many of the newest records; `count` says how many there are. */
const NAMED = 5;

/** One item for the private knowledge records kept aside because they did not read. */
export function privateRecordAttentionItems(
  records: readonly SetAsidePrivateRecord[] | null | undefined,
  observedAt: Date,
): PrivateRecordsSetAsideAttentionItemV1[] {
  const oldest = records?.[0];
  if (records === null || records === undefined || oldest === undefined) return [];
  const named = records.slice(-NAMED).reverse();
  return [
    {
      schemaVersion: 1,
      kind: "private_records_set_aside",
      itemId: "private_records_set_aside",
      state: "observed",
      count: records.length,
      records: named,
      since: oldest.at,
      ageSeconds: Math.max(0, Math.floor((observedAt.getTime() - Date.parse(oldest.at)) / 1000)),
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction:
        `${records.length === 1 ? "One private knowledge record" : `${records.length} private knowledge records`} ` +
        `did not read and ${records.length === 1 ? "was" : "were"} kept aside, newest first: ` +
        `${named.map((record) => `${record.path} (${record.reason}) at ${record.keptAt}`).join("; ")}. ` +
        `What each told is missing until it is restored; its module started again without it. ` +
        `Lervo removes a kept file after 30 days.`,
    },
  ];
}

/** Any agent can look at the kept file; the module that lost it already runs without it. */
export function privateRecordStep(item: PrivateRecordsSetAsideAttentionItemV1) {
  return {
    actor: "agent",
    waitingSince: item.since,
    recommendation:
      "Read each kept file, restore what its module still needs, and fix the module that wrote a record it cannot read",
  };
}
